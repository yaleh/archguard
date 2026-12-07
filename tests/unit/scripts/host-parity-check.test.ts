/**
 * Unit tests for scripts/check-host-parity.ts + the scripts/test.sh wiring.
 *
 * The positive case runs the real checker against this repository (exit 0, and the
 * --json report carries per-host skill existence, body bytes, `## Host mapping`
 * coverage, and dual-source SHA equality). The negative controls build a throw-away
 * fixture repo from the real trees and mutate exactly one thing each:
 *
 *   - delete one declared skill                → exit 1 (skill-missing)
 *   - grow a skill body past 24000 bytes       → exit 1 (skill-body-too-large)
 *   - delete plugin/agy/mcp_config.json        → exit 1 (mcp-declaration-missing)
 *   - drop one host from `## Host mapping`     → exit 1 (host-mapping-incomplete)
 *   - change one byte in the .agents copy      → exit 1 (workspace-plugin-copy-mismatch)
 *   - corrupt plugin/hosts.json                → exit 3 (hosts-unreadable), never 1 or 0
 *
 * The wiring tests execute the fixture's copy of scripts/test.sh with a PATH `npx`
 * shim that records whether vitest was reached: a healthy fixture reaches it
 * (exit 0, marker written), a parity-drifting fixture is stopped before it
 * (non-zero exit, no marker).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { skillBodyBytes } from '../../../scripts/check-host-parity.js';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const CHECKER_REL = 'scripts/check-host-parity.ts';
const CHECKER = path.join(REPO_ROOT, CHECKER_REL);
const HOSTS_JSON = path.join(REPO_ROOT, 'plugin', 'hosts.json');

const EXPECTED_HOSTS = ['agy', 'claude', 'codex'];
const PORTABLE_SKILLS = ['arch-layer-review', 'project-semantics-discovery'];
const HOST_ONLY_SKILLS = [
  'cognitive-analysis',
  'cognitive-prep',
  'feature-to-issues',
  'refactoring-lifecycle-management',
];

const fixtures: string[] = [];

function makeFixtureDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-parity-fixture-'));
  fixtures.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of fixtures.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** Copy one repo-relative path into the fixture root (missing paths are skipped). */
function copyIntoFixture(root: string, rel: string): void {
  const src = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(src)) return;
  fs.cpSync(src, path.join(root, rel), { recursive: true });
}

/**
 * Build a healthy fixture repo: every tree the checker reads, plus the test.sh
 * entrypoint and the checker itself (so the fixture's test.sh can self-locate).
 */
function buildFixture(): string {
  const root = makeFixtureDir();
  for (const rel of [
    '.agents/skills',
    '.claude/skills',
    'plugin/skills',
    'plugin/agy',
    'plugin/.mcp.json',
    'plugin/hosts.json',
    'scripts/install-codex-user-scope.mjs',
    'scripts/test.sh',
    CHECKER_REL,
  ]) {
    copyIntoFixture(root, rel);
  }
  return root;
}

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  report: any;
}

/** Run the checker against `root` in --json mode; parse the report when possible. */
function runChecker(root: string | null): RunResult {
  const args = ['--experimental-strip-types', CHECKER, '--json'];
  if (root !== null) args.push('--root', root);
  const result = spawnSync(process.execPath, args, { cwd: REPO_ROOT, encoding: 'utf8' });
  const stdout = result.stdout ?? '';
  let report: any = null;
  try {
    report = JSON.parse(stdout);
  } catch {
    report = null;
  }
  return { status: result.status, stdout, stderr: result.stderr ?? '', report };
}

function violationCodes(result: RunResult): string[] {
  if (!result.report || !Array.isArray(result.report.violations)) return [];
  return result.report.violations.map((violation: { code: string }) => violation.code);
}

/** Append `padding` bytes to every copy of a skill body so SHA parity is preserved. */
function padEveryCopy(root: string, skill: string, padding: number): void {
  for (const rel of [
    `.agents/skills/${skill}/SKILL.md`,
    `plugin/skills/${skill}/SKILL.md`,
    `plugin/agy/skills/${skill}/SKILL.md`,
  ]) {
    const file = path.join(root, rel);
    fs.appendFileSync(file, `\n${'x'.repeat(padding)}\n`);
  }
}

/** Replace a skill's `## Host mapping` section with one that mentions only two hosts. */
function stripAgyFromHostMapping(root: string, skill: string): void {
  for (const rel of [
    `.agents/skills/${skill}/SKILL.md`,
    `plugin/skills/${skill}/SKILL.md`,
    `plugin/agy/skills/${skill}/SKILL.md`,
  ]) {
    const file = path.join(root, rel);
    const content = fs.readFileSync(file, 'utf8');
    const marker = content.indexOf('## Host mapping');
    expect(marker, `${rel} has a Host mapping section to strip`).toBeGreaterThan(-1);
    fs.writeFileSync(
      file,
      `${content.slice(0, marker)}## Host mapping\n\n- \`claude\` — invoke by name\n- \`codex\` — reference by name\n`
    );
  }
}

function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

interface TestShRun {
  status: number | null;
  stdout: string;
  stderr: string;
  npxReached: boolean;
}

/**
 * Run a fixture's scripts/test.sh with an `npx` shim on PATH. The shim writes a marker
 * and exits 0, so the run never invokes vitest for real.
 */
function runFixtureTestSh(fixtureRoot: string): TestShRun {
  const binDir = path.join(fixtureRoot, 'shim-bin');
  fs.mkdirSync(binDir, { recursive: true });
  const marker = path.join(fixtureRoot, 'npx-reached.marker');
  fs.writeFileSync(
    path.join(binDir, 'npx'),
    `#!/usr/bin/env bash\necho "npx $*" >> "${marker}"\nexit 0\n`
  );
  fs.chmodSync(path.join(binDir, 'npx'), 0o755);

  const result = spawnSync('bash', [path.join(fixtureRoot, 'scripts', 'test.sh')], {
    cwd: fixtureRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ''}`,
      ARCHGUARD_TEST_TMPDIR: path.join(fixtureRoot, 'tmp'),
    },
  });

  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    npxReached: fs.existsSync(marker),
  };
}

// ---------------------------------------------------------------------------
// Positive: the real repository
// ---------------------------------------------------------------------------

describe('plugin/hosts.json — the single delivery contract', () => {
  it('declares exactly the three hosts, two portable skills, four host-only skills, and the agy pins', () => {
    const contract = JSON.parse(fs.readFileSync(HOSTS_JSON, 'utf8'));

    expect(Object.keys(contract.hosts).sort()).toEqual(EXPECTED_HOSTS);
    expect([...contract.portableSkills].sort()).toEqual([...PORTABLE_SKILLS].sort());

    expect(contract.hostOnlySkills).toHaveLength(4);
    expect(contract.hostOnlySkills.map((entry: { name: string }) => entry.name).sort()).toEqual(
      [...HOST_ONLY_SKILLS].sort()
    );
    for (const entry of contract.hostOnlySkills) {
      expect(entry.reason, `${entry.name} must carry a non-empty not-ported reason`).toMatch(/\S/);
      expect(fs.existsSync(path.join(REPO_ROOT, entry.path)), `${entry.name} path must exist`).toBe(
        true
      );
    }

    const agy = contract.hosts.agy;
    expect(agy.skillBodyLimitBytes).toBe(24000);
    expect(agy.mcp.kind).toBe('user-level');
    expect(agy.packageRoot.replace(/\/+$/, '')).toBe('plugin/agy');
  });
});

describe('check-host-parity.ts — real repository run', () => {
  it('exits 0 and reports per-host skill existence, body bytes, Host mapping coverage, and dual-source SHA equality', () => {
    const result = runChecker(null);
    expect(result.status, result.stderr).toBe(0);
    expect(result.report?.ok).toBe(true);
    expect(result.report?.violations).toEqual([]);

    const hosts = result.report.hosts;
    expect(Object.keys(hosts).sort()).toEqual(EXPECTED_HOSTS);

    for (const hostId of EXPECTED_HOSTS) {
      const host = hosts[hostId];
      expect(host.skills, `${hostId} declares the portable skills`).toHaveLength(2);
      for (const skill of host.skills) {
        expect(skill.exists, `${hostId}/${skill.name} exists`).toBe(true);
        expect(
          skill.directoryNameMatches,
          `${hostId}/${skill.name} directory name matches frontmatter name`
        ).toBe(true);
        expect(typeof skill.bodyBytes).toBe('number');
        expect(skill.withinBodyLimit, `${hostId}/${skill.name} body within limit`).toBe(true);
        expect(skill.bodyBytes).toBeLessThanOrEqual(skill.skillBodyLimitBytes);
        expect(skill.hostMapping.present).toBe(true);
        expect(
          skill.hostMapping.coversAllHosts,
          `${hostId}/${skill.name} Host mapping names all hosts`
        ).toBe(true);
        expect(skill.hostMapping.missingHosts).toEqual([]);
        expect(skill.canonicalParity.equal, `${hostId}/${skill.name} matches plugin/skills`).toBe(
          true
        );
      }
      expect(host.mcp.exists, `${hostId} MCP declaration exists`).toBe(true);
    }

    // agy carries the measured 24000-byte cap; its copies are real copies, not symlinks.
    for (const skill of hosts.agy.skills) {
      expect(skill.skillBodyLimitBytes).toBe(24000);
      expect(skill.canonicalParity.kind).toBe('copy');
    }

    // Dual source: .agents/skills and plugin/skills are byte-identical, verified independently.
    expect(result.report.dualSource).toHaveLength(2);
    for (const dual of result.report.dualSource) {
      expect(dual.equal).toBe(true);
      expect(dual.workspaceSha).toMatch(/^[0-9a-f]{64}$/);
      expect(dual.pluginSha).toBe(dual.workspaceSha);
      expect(sha256File(path.join(REPO_ROOT, dual.workspace))).toBe(
        sha256File(path.join(REPO_ROOT, dual.plugin))
      );
    }
  });
});

// ---------------------------------------------------------------------------
// Negative controls: a fixture repo, one mutation each
// ---------------------------------------------------------------------------

describe('check-host-parity.ts — negative controls', () => {
  it('a healthy fixture exits 0 (so each negative below isolates one cause)', () => {
    const fixture = buildFixture();
    const result = runChecker(fixture);
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.report?.ok).toBe(true);
  });

  it('deleting one declared skill exits 1 with skill-missing', () => {
    const fixture = buildFixture();
    fs.rmSync(path.join(fixture, 'plugin/agy/skills/project-semantics-discovery/SKILL.md'));

    const result = runChecker(fixture);
    expect(result.status).toBe(1);
    expect(result.report?.ok).toBe(false);
    expect(violationCodes(result)).toContain('skill-missing');
  });

  it('a skill body over 24000 bytes exits 1 with skill-body-too-large', () => {
    const fixture = buildFixture();
    const skillFile = path.join(fixture, 'plugin/agy/skills/arch-layer-review/SKILL.md');
    const before = skillBodyBytes(fs.readFileSync(skillFile, 'utf8'));
    padEveryCopy(fixture, 'arch-layer-review', 5000);
    const after = skillBodyBytes(fs.readFileSync(skillFile, 'utf8'));

    expect(after).toBeGreaterThan(24000);
    expect(after).toBeGreaterThan(before);

    const result = runChecker(fixture);
    expect(result.status).toBe(1);
    expect(violationCodes(result)).toContain('skill-body-too-large');
    expect(violationCodes(result)).not.toContain('skill-copy-mismatch');
  });

  it('a missing MCP declaration (plugin/agy/mcp_config.json) exits 1', () => {
    const fixture = buildFixture();
    fs.rmSync(path.join(fixture, 'plugin/agy/mcp_config.json'));

    const result = runChecker(fixture);
    expect(result.status).toBe(1);
    expect(violationCodes(result)).toContain('mcp-declaration-missing');
  });

  it('a portable SKILL.md Host mapping that omits a host exits 1', () => {
    const fixture = buildFixture();
    stripAgyFromHostMapping(fixture, 'arch-layer-review');

    const result = runChecker(fixture);
    expect(result.status).toBe(1);
    expect(violationCodes(result)).toContain('host-mapping-incomplete');
    const agySkill = result.report.hosts.agy.skills.find(
      (skill: { name: string }) => skill.name === 'arch-layer-review'
    );
    expect(agySkill.hostMapping.missingHosts).toEqual(['agy']);
    expect(agySkill.hostMapping.coversAllHosts).toBe(false);
  });

  it('changing one byte in .agents/skills breaks the dual-source pin with exit 1', () => {
    const fixture = buildFixture();
    fs.appendFileSync(
      path.join(fixture, '.agents/skills/project-semantics-discovery/SKILL.md'),
      'x'
    );

    const result = runChecker(fixture);
    expect(result.status).toBe(1);
    expect(violationCodes(result)).toContain('workspace-plugin-copy-mismatch');
    const dual = result.report.dualSource.find(
      (entry: { skill: string }) => entry.skill === 'project-semantics-discovery'
    );
    expect(dual.equal).toBe(false);
    expect(dual.workspaceSha).not.toBe(dual.pluginSha);
  });

  it('an unreadable / invalid plugin/hosts.json exits 3 — not 1 and not 0', () => {
    const fixture = buildFixture();
    fs.writeFileSync(path.join(fixture, 'plugin/hosts.json'), '{ "hosts": ');

    const result = runChecker(fixture);
    expect(result.status).toBe(3);
    expect(result.report?.ok).toBe(false);
    expect(result.report?.error?.code).toBe('hosts-unreadable');
    expect(violationCodes(result)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Static-gate wiring: scripts/test.sh runs the checker before vitest
// ---------------------------------------------------------------------------

describe('scripts/test.sh — host parity is a static gate before vitest', () => {
  it('contains the checker invocation before the first vitest exec', () => {
    const testSh = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'test.sh'), 'utf8');
    const checkerIdx = testSh.indexOf('scripts/check-host-parity.ts');
    const vitestIdx = testSh.indexOf('exec npx vitest');
    expect(checkerIdx, 'test.sh invokes check-host-parity.ts').toBeGreaterThan(-1);
    expect(vitestIdx, 'test.sh still execs vitest').toBeGreaterThan(-1);
    expect(checkerIdx, 'parity check runs before vitest').toBeLessThan(vitestIdx);
  });

  it('reaches vitest on a healthy fixture (checker exit 0 ⇒ suite continues)', () => {
    const fixture = buildFixture();
    const run = runFixtureTestSh(fixture);
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    expect(run.npxReached, 'npx (vitest) was reached').toBe(true);
  });

  it('a parity violation makes the suite non-zero and stops it before vitest', () => {
    const fixture = buildFixture();
    fs.rmSync(path.join(fixture, 'plugin/agy/skills/arch-layer-review/SKILL.md'));

    const run = runFixtureTestSh(fixture);
    expect(run.status).not.toBe(0);
    expect(run.npxReached, 'vitest must not be reached when parity is red').toBe(false);
    expect(`${run.stdout}${run.stderr}`).toContain('skill-missing');
  });
});
