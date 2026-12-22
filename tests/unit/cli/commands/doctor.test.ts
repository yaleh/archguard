/**
 * Unit tests for `archguard doctor` — the release precheck that verifies a
 * built dist actually carries the key symbols a release announces.
 *
 * The command is exercised in-process through commander (like the other
 * command tests): `process.exit` is spied so a red doctor does not kill the
 * test runner, and console output is captured and parsed as the JSON report.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { createDoctorCommand, declarationPattern, KEY_SYMBOLS } from '@/cli/commands/doctor.js';
import { createCLI } from '@/cli/index.js';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const ENGINE_LOADER_SOURCE = path.join(REPO_ROOT, 'src/cli/query/engine-loader.ts');

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archguard-doctor-'));
  tempDirs.push(dir);
  return dir;
}

/**
 * A minimal dist carrying every key symbol. `StalenessInfo` deliberately
 * references `StalenessStatus`, so deleting the one `export type` declaration
 * still leaves the name in the file — a substring search would miss it, a
 * declaration search must not.
 */
function makeDistFixture(): string {
  const dir = makeTempDir();
  const dist = path.join(dir, 'dist');
  fs.ensureDirSync(path.join(dist, 'cli/query'));

  fs.writeFileSync(path.join(dist, 'index.d.ts'), 'export declare const banner: string;\n');
  fs.writeFileSync(
    path.join(dist, 'cli/query/engine-loader.d.ts'),
    [
      "export type StalenessStatus = 'fresh' | 'stale' | 'not-checked';",
      'export interface StalenessInfo { status: StalenessStatus; }',
      'export declare function computeStaleness(generatedAt: string, head?: unknown): StalenessInfo;',
      'export declare function resolveScope(queryRoot: string, scopeKey?: string): Promise<unknown>;',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(dist, 'cli/query/engine-loader.js'),
    [
      'export function computeStaleness(generatedAt, head) { return {}; }',
      'export async function resolveScope(queryRoot, scopeKey) { return {}; }',
      '',
    ].join('\n')
  );

  return dist;
}

describe('createDoctorCommand', () => {
  let consoleLogSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  let processExitSpy: ReturnType<typeof vi.spyOn>;

  function stdoutText(): string {
    return consoleLogSpy.mock.calls.map((call) => call.join(' ')).join('\n');
  }

  function stderrText(): string {
    return consoleErrorSpy.mock.calls.map((call) => call.join(' ')).join('\n');
  }

  async function runDoctor(dist: string): Promise<Record<string, unknown>> {
    const cmd = createDoctorCommand();
    await cmd.parseAsync(['--json', '--dist', dist], { from: 'user' });
    return JSON.parse(stdoutText()) as Record<string, unknown>;
  }

  beforeEach(() => {
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    processExitSpy = vi.spyOn(process, 'exit').mockImplementation((_code?: number) => {
      return undefined as never;
    });
    // Deterministic build identity: the ambient env must not decide this test.
    vi.stubEnv('ARCHGUARD_BUILD_COMMIT', '');
  });

  afterEach(() => {
    consoleLogSpy.mockRestore();
    consoleErrorSpy.mockRestore();
    processExitSpy.mockRestore();
    vi.unstubAllEnvs();
    for (const dir of tempDirs.splice(0)) fs.removeSync(dir);
  });

  it('is registered as a top-level CLI subcommand', () => {
    const names = createCLI().commands.map((command) => command.name());
    expect(names).toContain('doctor');
  });

  it('accepts a dist fixture carrying all key symbols: exit 0, JSON has version/build/symbols', async () => {
    const dist = makeDistFixture();
    const report = await runDoctor(dist);

    expect(processExitSpy).not.toHaveBeenCalled();
    expect(report['status']).toBe('ok');
    expect(report).toHaveProperty('version');
    expect(report).toHaveProperty('build');
    expect(report).toHaveProperty('symbols');

    const build = report['build'] as Record<string, unknown>;
    expect(build['source']).toBe('not-checked');
    expect(build['commit']).toBeNull();
    expect(typeof build['distMtime']).toBe('string');

    const symbols = report['symbols'] as Array<Record<string, unknown>>;
    for (const name of KEY_SYMBOLS.map((spec) => spec.name)) {
      const entry = symbols.find((symbol) => symbol['name'] === name);
      expect(entry, `symbol ${name} missing from report`).toBeDefined();
      expect(entry?.['present']).toBe(true);
      expect((entry?.['where'] as string[]).length).toBeGreaterThan(0);
    }
  });

  it('deleting the StalenessStatus declaration: exit 1, present:false, doctor=missing-symbols', async () => {
    const dist = makeDistFixture();
    const declarationFile = path.join(dist, 'cli/query/engine-loader.d.ts');
    const declaration = "export type StalenessStatus = 'fresh' | 'stale' | 'not-checked';";
    const remaining = fs
      .readFileSync(declarationFile, 'utf8')
      .split('\n')
      .filter((line) => line !== declaration)
      .join('\n');
    fs.writeFileSync(declarationFile, remaining);

    // The name is still *referenced* by StalenessInfo; only the declaration is gone.
    expect(remaining).toContain('status: StalenessStatus');

    const report = await runDoctor(dist);

    expect(processExitSpy).toHaveBeenCalledWith(1);
    expect(report['status']).toBe('doctor=missing-symbols');
    const symbols = report['symbols'] as Array<Record<string, unknown>>;
    const entry = symbols.find((symbol) => symbol['name'] === 'StalenessStatus');
    expect(entry?.['present']).toBe(false);
    expect(entry?.['where']).toEqual([]);
    expect(stderrText()).toContain('doctor=missing-symbols');
  });

  it('reports doctor=missing-dist and exits 1 when the dist directory does not exist', async () => {
    const missing = path.join(makeTempDir(), 'no-such-dist');
    const report = await runDoctor(missing);

    expect(processExitSpy).toHaveBeenCalledWith(1);
    expect(report['status']).toBe('doctor=missing-dist');
    expect(stderrText()).toContain('doctor=missing-dist');
  });
});

describe('key symbol list maintenance', () => {
  it('every declared symbol is a real named declaration in engine-loader.ts', () => {
    const source = fs.readFileSync(ENGINE_LOADER_SOURCE, 'utf8');

    for (const spec of KEY_SYMBOLS) {
      // A name the released dist cannot contain (deleted or renamed in source)
      // would make the doctor announce a symbol that no longer exists.
      expect(
        declarationPattern(spec).test(source),
        `${spec.name} (${spec.kind}) must be exported by src/cli/query/engine-loader.ts`
      ).toBe(true);
    }
  });
});
