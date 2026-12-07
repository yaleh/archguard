#!/usr/bin/env node
/**
 * check-host-parity.ts — read-only parity checker for the three-host delivery contract.
 *
 * `plugin/hosts.json` is the single source of truth: it names the three hosts
 * (`claude`, `codex`, `agy`), the portable skills every host must ship, the
 * `.claude/skills/` skills that deliberately stay host-only, and per-host
 * `skills.delivery` / `mcp.kind` / `mcp.declaration` / `userInstall` / `verify`.
 *
 * The checker asserts, for every host package:
 *   - every declared portable skill exists and its directory name equals the
 *     `name:` value in the SKILL.md frontmatter;
 *   - the SKILL.md body stays within the host's byte cap (agy: 24000);
 *   - the SKILL.md carries a `## Host mapping` section that names every declared host;
 *   - the host's declared MCP file exists;
 *   - skill copies are pinned to `plugin/skills/<name>/SKILL.md`: a symlink must
 *     resolve to that directory, a real copy must have the same SHA-256.
 * It also asserts `.agents/skills/<name>/SKILL.md` (workspace discovery surface)
 * and `plugin/skills/<name>/SKILL.md` (plugin package source) are byte-identical.
 *
 * Exit codes (three-valued, never 0 on doubt):
 *   0  every declared host package and both canonical copies agree
 *   1  a declared skill / name / body cap / Host mapping / MCP file / copy parity is violated
 *   3  plugin/hosts.json is missing or not valid JSON (contract unreadable)
 *
 * Usage:
 *   node --experimental-strip-types scripts/check-host-parity.ts [--json] [--root <dir>]
 *
 * `--root` is the repository root to inspect (defaults to this script's parent).
 * It exists so tests can point the same checker at a throw-away fixture repo.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXIT_OK = 0;
export const EXIT_VIOLATION = 1;
export const EXIT_UNREADABLE = 3;

/** Hosts the contract must declare — exactly these, no more and no fewer. */
export const EXPECTED_HOSTS = ['agy', 'claude', 'codex'] as const;

/** The only skills that ship to every host. */
export const EXPECTED_PORTABLE_SKILLS = [
  'arch-layer-review',
  'project-semantics-discovery',
] as const;

/** agy 1.5.25 truncates skill bodies above this many bytes; the package pins it. */
export const DEFAULT_SKILL_BODY_LIMIT_BYTES = 24000;

export interface HostSkillDeclaration {
  delivery: string;
  canonicalSource?: string;
}

export interface HostMcpDeclaration {
  kind: string;
  declaration: string;
  [key: string]: unknown;
}

export interface HostDeclaration {
  packageRoot: string;
  skills: HostSkillDeclaration;
  mcp: HostMcpDeclaration;
  userInstall: string;
  verify: string;
  skillBodyLimitBytes?: number;
  [key: string]: unknown;
}

export interface HostOnlySkill {
  name: string;
  path: string;
  reason: string;
}

export interface HostsContract {
  version?: number;
  hosts: Record<string, HostDeclaration>;
  portableSkills: string[];
  hostOnlySkills: HostOnlySkill[];
}

export interface Violation {
  code: string;
  message: string;
}

export interface HostMappingCoverage {
  present: boolean;
  declaredHosts: string[];
  missingHosts: string[];
  coversAllHosts: boolean;
}

export interface CanonicalParity {
  kind: 'copy' | 'symlink' | 'absent';
  equal: boolean | null;
}

export interface SkillReport {
  name: string;
  path: string;
  exists: boolean;
  directoryNameMatches: boolean | null;
  bodyBytes: number | null;
  skillBodyLimitBytes: number;
  withinBodyLimit: boolean | null;
  hostMapping: HostMappingCoverage;
  canonicalParity: CanonicalParity;
}

export interface HostReport {
  packageRoot: string;
  packageRootExists: boolean;
  skills: SkillReport[];
  mcp: { declaration: string; exists: boolean };
}

export interface DualSourceReport {
  skill: string;
  workspace: string;
  plugin: string;
  workspaceSha: string | null;
  pluginSha: string | null;
  equal: boolean;
}

export interface ParityReport {
  ok: boolean;
  root: string;
  hosts: Record<string, HostReport>;
  portableSkills: string[];
  hostOnlySkills: HostOnlySkill[];
  dualSource: DualSourceReport[];
  violations: Violation[];
}

export interface UnreadableContract {
  ok: false;
  root: string;
  error: { code: string; message: string };
}

// ---------------------------------------------------------------------------
// Read-only filesystem helpers
// ---------------------------------------------------------------------------

/** SHA-256 hex digest of a file's bytes, or null when the file is absent. */
export function sha256File(file: string): string | null {
  if (!fs.existsSync(file)) return null;
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** Byte length of a SKILL.md body: everything after the closing frontmatter fence. */
export function skillBodyBytes(content: string): number {
  const lines = content.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return Buffer.byteLength(content, 'utf8');
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      close = i;
      break;
    }
  }
  if (close === -1) return Buffer.byteLength(content, 'utf8');
  return Buffer.byteLength(lines.slice(close + 1).join('\n'), 'utf8');
}

/** The `name:` value from a SKILL.md YAML frontmatter block, or null. */
export function frontmatterName(content: string): string | null {
  const lines = content.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return null;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') break;
    const match = lines[i].match(/^name:\s*(.+?)\s*$/);
    if (match) return match[1];
  }
  return null;
}

/** The text under a `## Host mapping` heading (up to the next `## ` heading), or null. */
export function hostMappingSection(content: string): string | null {
  const lines = content.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^##[ \t]+Host mapping[ \t]*$/i.test(lines[i])) {
      start = i;
      break;
    }
  }
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##[ \t]/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join('\n');
}

/** True when a host name appears in `text` as a standalone token (case-insensitive). */
export function hostTokenPresent(text: string, host: string): boolean {
  const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9_])${escaped}([^a-z0-9_]|$)`, 'i').test(text);
}

/** Coverage of the declared hosts inside a `## Host mapping` section. */
export function hostMappingCoverage(
  section: string | null,
  declaredHosts: string[]
): HostMappingCoverage {
  if (section === null) {
    return {
      present: false,
      declaredHosts: [...declaredHosts],
      missingHosts: [...declaredHosts],
      coversAllHosts: false,
    };
  }
  const missingHosts = declaredHosts.filter((host) => !hostTokenPresent(section, host));
  return {
    present: true,
    declaredHosts: [...declaredHosts],
    missingHosts,
    coversAllHosts: missingHosts.length === 0,
  };
}

function normalizeRel(relativePath: string): string {
  return relativePath.replace(/\\/g, '/').replace(/\/+$/, '');
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

// ---------------------------------------------------------------------------
// Contract validation
// ---------------------------------------------------------------------------

/**
 * Validate the shape and the pinned values of `plugin/hosts.json`.
 * Returns violations rather than throwing so the caller can report all of them.
 */
export function validateContract(root: string, contract: HostsContract): Violation[] {
  const violations: Violation[] = [];
  const hosts = contract.hosts && typeof contract.hosts === 'object' ? contract.hosts : null;

  if (!hosts) {
    violations.push({
      code: 'contract-hosts-missing',
      message: 'hosts.json has no `hosts` object',
    });
    return violations;
  }

  const actualHosts = Object.keys(hosts).sort();
  if (JSON.stringify(actualHosts) !== JSON.stringify([...EXPECTED_HOSTS])) {
    violations.push({
      code: 'hosts-set',
      message: `hosts.json must declare exactly ${EXPECTED_HOSTS.join(', ')}; saw ${actualHosts.join(', ') || '(none)'}`,
    });
  }

  const portable = Array.isArray(contract.portableSkills)
    ? [...contract.portableSkills].sort()
    : null;
  if (!portable || JSON.stringify(portable) !== JSON.stringify([...EXPECTED_PORTABLE_SKILLS])) {
    violations.push({
      code: 'portable-skills-set',
      message: `portableSkills must be exactly ${EXPECTED_PORTABLE_SKILLS.join(', ')}; saw ${portable ? portable.join(', ') : '(missing)'}`,
    });
  }

  const hostOnly = Array.isArray(contract.hostOnlySkills) ? contract.hostOnlySkills : [];
  const claudeSkillsDir = path.join(root, '.claude', 'skills');
  const onDisk = fs.existsSync(claudeSkillsDir)
    ? fs
        .readdirSync(claudeSkillsDir, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() && fs.existsSync(path.join(claudeSkillsDir, entry.name, 'SKILL.md'))
        )
        .map((entry) => entry.name)
        .sort()
    : [];
  const declaredHostOnly = hostOnly
    .map((entry) => entry && entry.name)
    .filter(isNonEmptyString)
    .sort();
  if (JSON.stringify(declaredHostOnly) !== JSON.stringify(onDisk)) {
    violations.push({
      code: 'host-only-skills-set',
      message: `hostOnlySkills must list exactly the .claude/skills/ skills (${onDisk.join(', ') || '(none)'}); saw ${declaredHostOnly.join(', ') || '(none)'}`,
    });
  }
  for (const entry of hostOnly) {
    if (
      !entry ||
      !isNonEmptyString(entry.name) ||
      !isNonEmptyString(entry.path) ||
      !isNonEmptyString(entry.reason)
    ) {
      violations.push({
        code: 'host-only-skill-shape',
        message: 'every hostOnlySkills entry needs non-empty name, path, and reason',
      });
      continue;
    }
    if (!fs.existsSync(path.join(root, entry.path))) {
      violations.push({
        code: 'host-only-skill-missing',
        message: `${entry.name}: declared path ${entry.path} does not exist`,
      });
    }
  }

  for (const [hostId, host] of Object.entries(hosts)) {
    if (!host || typeof host !== 'object') {
      violations.push({ code: 'host-shape', message: `${hostId}: host entry is not an object` });
      continue;
    }
    if (!isNonEmptyString(host.packageRoot)) {
      violations.push({ code: 'host-field', message: `${hostId}: missing packageRoot` });
    }
    if (
      !host.skills ||
      typeof host.skills !== 'object' ||
      !isNonEmptyString(host.skills.delivery)
    ) {
      violations.push({ code: 'host-field', message: `${hostId}: missing skills.delivery` });
    }
    if (!host.mcp || typeof host.mcp !== 'object' || !isNonEmptyString(host.mcp.kind)) {
      violations.push({ code: 'host-field', message: `${hostId}: missing mcp.kind` });
    }
    if (!host.mcp || typeof host.mcp !== 'object' || !isNonEmptyString(host.mcp.declaration)) {
      violations.push({ code: 'host-field', message: `${hostId}: missing mcp.declaration` });
    }
    if (!isNonEmptyString(host.userInstall)) {
      violations.push({ code: 'host-field', message: `${hostId}: missing userInstall` });
    }
    if (!isNonEmptyString(host.verify)) {
      violations.push({ code: 'host-field', message: `${hostId}: missing verify` });
    }
  }

  const agy = hosts.agy;
  if (agy && typeof agy === 'object') {
    if (agy.skillBodyLimitBytes !== DEFAULT_SKILL_BODY_LIMIT_BYTES) {
      violations.push({
        code: 'agy-skill-body-limit',
        message: `agy.skillBodyLimitBytes must be ${DEFAULT_SKILL_BODY_LIMIT_BYTES}; saw ${String(agy.skillBodyLimitBytes)}`,
      });
    }
    if (!agy.mcp || agy.mcp.kind !== 'user-level') {
      violations.push({
        code: 'agy-mcp-kind',
        message: `agy.mcp.kind must be "user-level" (plugin-level cwd is the install directory); saw ${String(agy.mcp && agy.mcp.kind)}`,
      });
    }
    if (normalizeRel(agy.packageRoot ?? '') !== 'plugin/agy') {
      violations.push({
        code: 'agy-package-root',
        message: `agy.packageRoot must point at plugin/agy/; saw ${String(agy.packageRoot)}`,
      });
    }
  }

  return violations;
}

// ---------------------------------------------------------------------------
// Per-host and dual-source checks
// ---------------------------------------------------------------------------

function canonicalSkillDir(root: string, skill: string): string {
  return path.join(root, 'plugin', 'skills', skill);
}

function checkCanonicalParity(
  root: string,
  deliverySkillDir: string,
  skill: string
): CanonicalParity {
  const canonicalDir = canonicalSkillDir(root, skill);
  const canonicalFile = path.join(canonicalDir, 'SKILL.md');
  if (!fs.existsSync(canonicalFile)) return { kind: 'absent', equal: false };
  if (fs.lstatSync(deliverySkillDir).isSymbolicLink()) {
    const resolved = fs.realpathSync(deliverySkillDir);
    return { kind: 'symlink', equal: resolved === fs.realpathSync(canonicalDir) };
  }
  return {
    kind: 'copy',
    equal: sha256File(path.join(deliverySkillDir, 'SKILL.md')) === sha256File(canonicalFile),
  };
}

function checkHost(
  root: string,
  hostId: string,
  host: HostDeclaration,
  portableSkills: string[],
  declaredHosts: string[],
  violations: Violation[]
): HostReport {
  const deliveryDir = path.join(root, host.skills.delivery);
  const limit = host.skillBodyLimitBytes ?? DEFAULT_SKILL_BODY_LIMIT_BYTES;
  const skills: SkillReport[] = [];

  if (!fs.existsSync(deliveryDir) || !fs.statSync(deliveryDir).isDirectory()) {
    violations.push({
      code: 'skills-delivery-missing',
      message: `${hostId}: skills.delivery ${host.skills.delivery} is not a directory`,
    });
  }

  for (const skill of portableSkills) {
    const skillDir = path.join(deliveryDir, skill);
    const skillFile = path.join(skillDir, 'SKILL.md');
    const exists = fs.existsSync(skillFile);
    const entry: SkillReport = {
      name: skill,
      path: normalizeRel(path.relative(root, skillDir)),
      exists,
      directoryNameMatches: null,
      bodyBytes: null,
      skillBodyLimitBytes: limit,
      withinBodyLimit: null,
      hostMapping: hostMappingCoverage(null, declaredHosts),
      canonicalParity: { kind: 'absent', equal: null },
    };

    if (!exists) {
      violations.push({
        code: 'skill-missing',
        message: `${hostId}: declared skill ${skill} is missing at ${entry.path}/SKILL.md`,
      });
    } else {
      const content = fs.readFileSync(skillFile, 'utf8');
      const declaredName = frontmatterName(content);
      const bytes = skillBodyBytes(content);
      entry.directoryNameMatches = declaredName === skill;
      entry.bodyBytes = bytes;
      entry.withinBodyLimit = bytes <= limit;
      entry.hostMapping = hostMappingCoverage(hostMappingSection(content), declaredHosts);
      if (!entry.directoryNameMatches) {
        violations.push({
          code: 'skill-name-mismatch',
          message: `${hostId}: ${entry.path}/SKILL.md declares name "${String(declaredName)}", directory is "${skill}"`,
        });
      }
      if (!entry.withinBodyLimit) {
        violations.push({
          code: 'skill-body-too-large',
          message: `${hostId}: ${skill} body is ${bytes} bytes, limit is ${limit}`,
        });
      }
      if (!entry.hostMapping.present) {
        violations.push({
          code: 'host-mapping-missing',
          message: `${hostId}: ${skill} has no "## Host mapping" section`,
        });
      } else if (!entry.hostMapping.coversAllHosts) {
        violations.push({
          code: 'host-mapping-incomplete',
          message: `${hostId}: ${skill} Host mapping omits ${entry.hostMapping.missingHosts.join(', ')}`,
        });
      }
      if (fs.existsSync(canonicalSkillDir(root, skill))) {
        entry.canonicalParity = checkCanonicalParity(root, skillDir, skill);
        if (entry.canonicalParity.equal !== true) {
          violations.push({
            code:
              entry.canonicalParity.kind === 'symlink'
                ? 'skill-symlink-target-mismatch'
                : 'skill-copy-mismatch',
            message: `${hostId}: ${entry.path} is not byte-identical to plugin/skills/${skill}/ (${entry.canonicalParity.kind})`,
          });
        }
      }
    }

    skills.push(entry);
  }

  const mcpFile = path.join(root, host.mcp.declaration);
  const mcpExists = fs.existsSync(mcpFile);
  if (!mcpExists) {
    violations.push({
      code: 'mcp-declaration-missing',
      message: `${hostId}: MCP declaration ${host.mcp.declaration} is missing`,
    });
  }

  const packageRootExists = fs.existsSync(path.join(root, host.packageRoot));
  if (!packageRootExists) {
    violations.push({
      code: 'package-root-missing',
      message: `${hostId}: packageRoot ${host.packageRoot} does not exist`,
    });
  }

  return {
    packageRoot: host.packageRoot,
    packageRootExists,
    skills,
    mcp: { declaration: host.mcp.declaration, exists: mcpExists },
  };
}

function checkDualSource(
  root: string,
  portableSkills: string[],
  violations: Violation[]
): DualSourceReport[] {
  return portableSkills.map((skill) => {
    const workspace = path.join(root, '.agents', 'skills', skill, 'SKILL.md');
    const plugin = path.join(root, 'plugin', 'skills', skill, 'SKILL.md');
    const workspaceSha = sha256File(workspace);
    const pluginSha = sha256File(plugin);
    const equal = workspaceSha !== null && workspaceSha === pluginSha;
    if (!equal) {
      violations.push({
        code: 'workspace-plugin-copy-mismatch',
        message: `.agents/skills/${skill}/SKILL.md and plugin/skills/${skill}/SKILL.md must be byte-identical (${String(workspaceSha)} vs ${String(pluginSha)})`,
      });
    }
    return {
      skill,
      workspace: normalizeRel(path.relative(root, workspace)),
      plugin: normalizeRel(path.relative(root, plugin)),
      workspaceSha,
      pluginSha,
      equal,
    };
  });
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Run every parity check against `root`. Exit code 0/1; 3 only when the contract is unreadable. */
export function runParityCheck(root: string): {
  exitCode: number;
  report: ParityReport | UnreadableContract;
} {
  const contractFile = path.join(root, 'plugin', 'hosts.json');
  let contract: HostsContract;
  try {
    contract = JSON.parse(fs.readFileSync(contractFile, 'utf8')) as HostsContract;
  } catch (error) {
    return {
      exitCode: EXIT_UNREADABLE,
      report: {
        ok: false,
        root,
        error: {
          code: 'hosts-unreadable',
          message: `cannot read ${normalizeRel(path.relative(root, contractFile))}: ${error instanceof Error ? error.message : String(error)}`,
        },
      },
    };
  }

  const violations: Violation[] = validateContract(root, contract);
  const hosts = contract.hosts && typeof contract.hosts === 'object' ? contract.hosts : {};
  const portableSkills = Array.isArray(contract.portableSkills)
    ? contract.portableSkills.filter(isNonEmptyString)
    : [];
  const declaredHosts = Object.keys(hosts).sort();

  const hostReports: Record<string, HostReport> = {};
  for (const [hostId, host] of Object.entries(hosts).sort(([a], [b]) => a.localeCompare(b))) {
    if (!host || typeof host !== 'object') continue;
    hostReports[hostId] = checkHost(root, hostId, host, portableSkills, declaredHosts, violations);
  }

  const dualSource = checkDualSource(root, portableSkills, violations);

  return {
    exitCode: violations.length === 0 ? EXIT_OK : EXIT_VIOLATION,
    report: {
      ok: violations.length === 0,
      root,
      hosts: hostReports,
      portableSkills,
      hostOnlySkills: Array.isArray(contract.hostOnlySkills) ? contract.hostOnlySkills : [],
      dualSource,
      violations,
    },
  };
}

/** Human-readable summary of a parity report. */
export function formatReport(report: ParityReport): string {
  const lines: string[] = [];
  lines.push(`host delivery parity @ ${report.root}`);
  for (const [hostId, host] of Object.entries(report.hosts)) {
    const parts = host.skills.map((skill) => {
      const mapping = skill.hostMapping.present
        ? skill.hostMapping.coversAllHosts
          ? `host-mapping=${skill.hostMapping.declaredHosts.length}/${skill.hostMapping.declaredHosts.length}`
          : `host-mapping missing ${skill.hostMapping.missingHosts.join(',')}`
        : 'host-mapping absent';
      const copy =
        skill.canonicalParity.equal === true
          ? `${skill.canonicalParity.kind}=ok`
          : `${skill.canonicalParity.kind}=MISMATCH`;
      return `${skill.name}(${skill.bodyBytes ?? 'absent'}B/${skill.skillBodyLimitBytes}B ${mapping} ${copy})`;
    });
    lines.push(
      `  ${hostId}: ${parts.join(', ')}; mcp ${host.mcp.declaration}=${host.mcp.exists ? 'ok' : 'MISSING'}`
    );
  }
  for (const dual of report.dualSource) {
    lines.push(
      `  dual-source ${dual.skill}: ${dual.equal ? 'sha equal' : `SHA MISMATCH (${String(dual.workspaceSha)} vs ${String(dual.pluginSha)})`}`
    );
  }
  if (report.violations.length === 0) {
    lines.push('OK');
  } else {
    for (const violation of report.violations)
      lines.push(`VIOLATION ${violation.code}: ${violation.message}`);
  }
  return lines.join('\n');
}

interface CliOptions {
  root: string;
  json: boolean;
}

function parseArgs(argv: string[], defaultRoot: string): CliOptions {
  const options: CliOptions = { root: defaultRoot, json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      options.json = true;
    } else if (arg === '--root') {
      const value = argv[i + 1];
      if (!value) throw new Error('--root requires a directory');
      options.root = path.resolve(value);
      i++;
    } else if (arg === '-h' || arg === '--help') {
      throw new Error(
        'usage: node --experimental-strip-types scripts/check-host-parity.ts [--json] [--root <dir>]'
      );
    }
  }
  return options;
}

const scriptPath = fileURLToPath(import.meta.url);
const isEntrypoint =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(scriptPath);

if (isEntrypoint) {
  const defaultRoot = path.resolve(path.dirname(scriptPath), '..');
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2), defaultRoot);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }

  const { exitCode, report } = runParityCheck(options.root);
  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else if ('error' in report) {
    process.stderr.write(`UNREADABLE ${report.error.code}: ${report.error.message}\n`);
  } else {
    process.stdout.write(`${formatReport(report)}\n`);
  }
  process.exit(exitCode);
}
