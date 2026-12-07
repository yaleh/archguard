/**
 * Unit tests for the agy install package (plugin/agy).
 *
 * These assertions mechanically pin the structural decisions recorded in
 * docs/dev-guide/agy-host-support-spike.md (## 包结构决定) and
 * docs/dev-guide/agy-npm-package-form-spike.md (## 结论 / ## 证据补全):
 *
 *  - plugin.json declares name "archguard" and a non-empty version (strict mode fails versionless);
 *  - skills/ holds exactly the two canonical skills, directory name == SKILL.md `name:`, and each
 *    body stays within agy 1.5.25's 24000-byte load cap;
 *  - the agy skill copies are real copies byte-identical to plugin/skills/ (no symlink, and no
 *    independently-authored third copy anywhere in the repo);
 *  - mcp_config.json is strict JSON (no // or slash-star comments) declaring the archguard stdio
 *    server with a non-empty args array;
 *  - the npm tarball carries plugin.json + mcp_config.json + both SKILL.md files and never carries
 *    a node_modules/ path, even when a node_modules/ directory exists at the package root.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const PKG_ROOT = path.join(REPO_ROOT, 'plugin', 'agy');
const CANONICAL_SKILLS_ROOT = path.join(REPO_ROOT, 'plugin', 'skills');

const EXPECTED_SKILLS = ['arch-layer-review', 'project-semantics-discovery'] as const;
const MAX_BODY_BYTES = 24000;

/** Read a file as UTF-8. */
function readText(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

/** SHA-256 hex digest of a file's bytes. */
function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * Byte length of a SKILL.md *body* — the bytes after the closing frontmatter fence.
 * Mirrors the agy 1.5.25 measurement (body at/under 24000 B is not truncated).
 */
function skillBodyBytes(content: string): number {
  const lines = content.split('\n');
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

/** Extract the `name:` value from a SKILL.md YAML frontmatter block. */
function frontmatterName(content: string): string | null {
  const lines = content.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return null;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') break;
    const match = lines[i].match(/^name:\s*(.+?)\s*$/);
    if (match) return match[1];
  }
  return null;
}

/** Recursively collect symlinks under a directory (empty array if the dir is absent). */
function collectSymlinks(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const found: string[] = [];
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        found.push(path.relative(REPO_ROOT, full));
      } else if (entry.isDirectory()) {
        walk(full);
      }
    }
  };
  walk(dir);
  return found;
}

interface NpmPackResult {
  files?: Array<{ path: string }>;
}

/** Run `npm pack --dry-run --json` in a package root and return the packed file paths. */
function npmPackFilePaths(pkgRoot: string): string[] {
  const stdout = execFileSync('npm', ['pack', '--dry-run', '--json'], {
    cwd: pkgRoot,
    encoding: 'utf8',
  });
  const parsed = JSON.parse(stdout) as NpmPackResult[] | NpmPackResult;
  const result = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!result || !Array.isArray(result.files)) {
    throw new Error(`unexpected npm pack --json shape: ${stdout.slice(0, 200)}`);
  }
  return result.files.map((f) => f.path);
}

/** Recursively copy a directory tree (used to build an isolated pack scratch tree). */
function copyTree(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else fs.copyFileSync(from, to);
  }
}

/** Relative paths of every regular file under a directory. */
function listFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(path.relative(dir, full));
    }
  };
  walk(dir);
  return out.sort();
}

describe('agy plugin package — plugin.json', () => {
  it('exists with name "archguard" and a non-empty version', () => {
    const file = path.join(PKG_ROOT, 'plugin.json');
    expect(fs.existsSync(file)).toBe(true);
    const manifest = JSON.parse(readText(file)) as Record<string, unknown>;
    expect(manifest.name).toBe('archguard');
    expect(typeof manifest.version).toBe('string');
    expect((manifest.version as string).length).toBeGreaterThan(0);
    // Claude-style `commands` is an ignored field that reds `agy plugin validate --strict`.
    expect(manifest).not.toHaveProperty('commands');
  });

  it('passes `agy plugin validate --strict` when the agy binary is available', () => {
    const probe = spawnSync('agy', ['--version'], { encoding: 'utf8' });
    if (probe.error || probe.status !== 0) {
      // agy is host-provided; on a machine without it this arm is not evaluable.
      return;
    }
    const version = probe.stdout.trim();
    const result = spawnSync('agy', ['plugin', 'validate', PKG_ROOT, '--strict'], {
      encoding: 'utf8',
    });
    expect(result.status, `agy ${version} strict validate stderr: ${result.stderr}`).toBe(0);
    expect(result.stdout).toContain('skills 2');
    expect(result.stdout).toContain('mcpServers 1');
  });
});

describe('agy plugin package — skills', () => {
  it('contains exactly the two canonical skill directories', () => {
    const skillsDir = path.join(PKG_ROOT, 'skills');
    const entries = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort();
    expect(entries).toEqual([...EXPECTED_SKILLS].sort());
  });

  it('uses real directories, not symlinks, whose names equal each SKILL.md name:', () => {
    for (const name of EXPECTED_SKILLS) {
      const dir = path.join(PKG_ROOT, 'skills', name);
      const stat = fs.lstatSync(dir);
      expect(stat.isDirectory(), `${name} must be a real directory`).toBe(true);
      expect(stat.isSymbolicLink()).toBe(false);

      const content = readText(path.join(dir, 'SKILL.md'));
      expect(frontmatterName(content), `${name}/SKILL.md frontmatter name`).toBe(name);
    }
  });

  it('keeps every skill body within the 24000-byte agy load cap', () => {
    for (const name of EXPECTED_SKILLS) {
      const content = readText(path.join(PKG_ROOT, 'skills', name, 'SKILL.md'));
      const bytes = skillBodyBytes(content);
      expect(bytes, `${name} body bytes`).toBeGreaterThan(0);
      expect(bytes, `${name} body bytes`).toBeLessThanOrEqual(MAX_BODY_BYTES);
    }
  });

  it('ships copies byte-identical to plugin/skills (single source of truth)', () => {
    for (const name of EXPECTED_SKILLS) {
      const canonical = sha256File(path.join(CANONICAL_SKILLS_ROOT, name, 'SKILL.md'));
      const shipped = sha256File(path.join(PKG_ROOT, 'skills', name, 'SKILL.md'));
      expect(shipped, `${name} SKILL.md must match plugin/skills`).toBe(canonical);
    }
  });

  it('mirrors every canonical skill file (not just SKILL.md) byte-for-byte', () => {
    for (const name of EXPECTED_SKILLS) {
      const canonicalDir = path.join(CANONICAL_SKILLS_ROOT, name);
      const shippedDir = path.join(PKG_ROOT, 'skills', name);
      for (const rel of listFilesRecursive(canonicalDir)) {
        const shipped = path.join(shippedDir, rel);
        expect(fs.existsSync(shipped), `missing plugin/agy/skills/${name}/${rel}`).toBe(true);
        expect(sha256File(shipped), `${name}/${rel} differs from plugin/skills`).toBe(
          sha256File(path.join(canonicalDir, rel))
        );
      }
    }
  });

  it('contains no third, independently-authored copy of either skill', () => {
    // Tracked + untracked-not-ignored SKILL.md files (avoids walking node_modules).
    const listing = execFileSync(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '*.md'],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    );
    const copies = listing
      .split('\0')
      .filter(Boolean)
      .filter((rel) => path.basename(rel) === 'SKILL.md')
      .filter((rel) =>
        (EXPECTED_SKILLS as readonly string[]).includes(path.basename(path.dirname(rel)))
      );

    expect(copies.length).toBeGreaterThanOrEqual(2);
    for (const rel of copies) {
      const name = path.basename(path.dirname(rel));
      const canonical = sha256File(path.join(CANONICAL_SKILLS_ROOT, name, 'SKILL.md'));
      expect(sha256File(path.join(REPO_ROOT, rel)), `${rel} drifted from plugin/skills`).toBe(
        canonical
      );
    }
  });

  it('commits no symlinks anywhere under plugin/agy', () => {
    expect(collectSymlinks(PKG_ROOT)).toEqual([]);
  });
});

describe('agy plugin package — mcp_config.json', () => {
  const file = path.join(PKG_ROOT, 'mcp_config.json');

  it('is strict JSON (JSON.parse succeeds, no comment markers)', () => {
    const raw = readText(file);
    // agy's validator tolerates comments while the installer JSON.parse()s; a comment here would
    // be silently dropped at install time, so the source must be strict JSON.
    expect(raw).not.toContain('//');
    expect(raw).not.toContain('/*');
    expect(() => JSON.parse(raw) as unknown).not.toThrow();
  });

  it('declares the archguard stdio server with non-empty args', () => {
    const config = JSON.parse(readText(file)) as {
      mcpServers?: Record<string, { command?: string; args?: unknown }>;
    };
    const server = config.mcpServers?.archguard;
    expect(server, 'mcpServers.archguard must exist').toBeDefined();
    if (!server || typeof server.command !== 'string' || !Array.isArray(server.args)) {
      throw new Error('mcpServers.archguard must declare a string command and an args array');
    }
    expect(server.command.length).toBeGreaterThan(0);
    expect(server.args.length).toBeGreaterThan(0);
  });
});

describe('agy plugin package — npm tarball', () => {
  const scratchDirs: string[] = [];

  afterEach(() => {
    for (const dir of scratchDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('package.json files whitelist includes the plugin payloads and excludes node_modules', () => {
    const pkg = JSON.parse(readText(path.join(PKG_ROOT, 'package.json'))) as {
      files?: string[];
    };
    expect(pkg.files).toEqual(
      expect.arrayContaining(['plugin.json', 'mcp_config.json', 'skills/'])
    );
    expect(pkg.files ?? []).not.toContain('node_modules');
    expect(pkg.files ?? []).not.toContain('node_modules/');
  });

  it('packs plugin.json, mcp_config.json and both SKILL.md files, with no node_modules path', () => {
    const files = npmPackFilePaths(PKG_ROOT);
    expect(files).toEqual(
      expect.arrayContaining([
        'plugin.json',
        'mcp_config.json',
        'skills/arch-layer-review/SKILL.md',
        'skills/project-semantics-discovery/SKILL.md',
      ])
    );
    expect(files.filter((p) => p.includes('node_modules/'))).toEqual([]);
  });

  it('excludes node_modules from the tarball even when a node_modules/ directory exists', () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'archguard-agy-pack-'));
    scratchDirs.push(scratch);
    copyTree(PKG_ROOT, scratch);

    // Simulate a checkout where someone ran `npm install` in the package root.
    const depDir = path.join(scratch, 'node_modules', 'sentinel-pkg');
    fs.mkdirSync(depDir, { recursive: true });
    fs.writeFileSync(
      path.join(depDir, 'package.json'),
      JSON.stringify({ name: 'sentinel-pkg', version: '0.0.0' })
    );
    fs.writeFileSync(path.join(depDir, 'index.js'), 'module.exports = 1;\n');

    const files = npmPackFilePaths(scratch);
    expect(files).toEqual(
      expect.arrayContaining([
        'plugin.json',
        'mcp_config.json',
        'skills/arch-layer-review/SKILL.md',
        'skills/project-semantics-discovery/SKILL.md',
      ])
    );
    expect(files.filter((p) => p.includes('node_modules/'))).toEqual([]);
  });
});
