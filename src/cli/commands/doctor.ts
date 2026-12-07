/**
 * `archguard doctor` — release precheck for a built `dist/`.
 *
 * "Published" is not the same as "actually fixed": a release can ship a dist
 * that lacks a symbol the docs announce. This command turns the manual check
 * into an executable release precondition:
 *
 *  - version: the `package.json` version of the build under inspection;
 *  - build:   where the build came from. `ARCHGUARD_BUILD_COMMIT` is the only
 *             accepted source; when it is unset the command says `not-checked`
 *             and states the reason instead of guessing;
 *  - symbols: declarative key-symbol list checked for a *declaration* in the
 *             type/runtime modules of the dist (a mere mention, e.g.
 *             `status: StalenessStatus`, does not count as the symbol existing).
 *
 * Exit codes: 0 all required symbols present; 1 otherwise (`doctor=missing-symbols`
 * or `doctor=missing-dist` is written to stderr). `--json` always writes a
 * parseable report to stdout.
 */

import { Command } from 'commander';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

export type KeySymbolKind = 'type' | 'interface' | 'function';

export interface KeySymbolSpec {
  name: string;
  kind: KeySymbolKind;
  /** A missing required symbol turns the doctor red. */
  required: boolean;
}

/**
 * Symbols a release must ship. Each entry is maintained here and pinned against
 * the source by `tests/unit/cli/commands/doctor.test.ts`, so the list cannot
 * silently announce a symbol that no longer exists.
 */
export const KEY_SYMBOLS: readonly KeySymbolSpec[] = Object.freeze([
  { name: 'StalenessStatus', kind: 'type', required: true },
  { name: 'StalenessInfo', kind: 'interface', required: true },
  { name: 'computeStaleness', kind: 'function', required: true },
  { name: 'resolveScope', kind: 'function', required: true },
]);

/** Files inside the dist that are searched, in declaration-then-runtime order. */
export const SYMBOL_SOURCE_FILES: readonly string[] = Object.freeze([
  'index.d.ts',
  'cli/query/engine-loader.d.ts',
  'cli/query/engine-loader.js',
]);

export interface DoctorSymbolResult {
  name: string;
  kind: KeySymbolKind;
  required: boolean;
  present: boolean;
  /** Dist-relative files that carry the symbol's declaration. */
  where: string[];
}

export interface DoctorBuildInfo {
  commit: string | null;
  source: 'env' | 'not-checked';
  /** mtime of the inspected dist directory, ISO-8601; null when absent. */
  distMtime: string | null;
  /** Present only for `not-checked`, so the omission is explained. */
  reason?: string;
}

export interface DoctorReport {
  status: 'ok' | 'doctor=missing-symbols' | 'doctor=missing-dist';
  version: string | null;
  build: DoctorBuildInfo;
  symbols: DoctorSymbolResult[];
  dist: string;
}

export interface DoctorOutcome {
  report: DoctorReport;
  exitCode: 0 | 1;
}

/**
 * A declaration of the symbol, not just any occurrence of its name. This is what
 * makes deleting `export type StalenessStatus = ...` visible even though
 * `StalenessInfo` still *references* `StalenessStatus`.
 */
export function declarationPattern(spec: KeySymbolSpec): RegExp {
  const declaration =
    spec.kind === 'function'
      ? String.raw`(?:async\s+)?function\s+${spec.name}\s*\(`
      : String.raw`${spec.kind}\s+${spec.name}\b`;
  return new RegExp(String.raw`\bexport\s+(?:declare\s+)?${declaration}`);
}

/** `package.json` version of the inspected build (dist/..), with this CLI's own as fallback. */
function readPackageVersion(distDir: string): string | null {
  const candidates = [
    path.resolve(distDir, '..', 'package.json'),
    fileURLToPath(new URL('../../../package.json', import.meta.url)),
  ];
  for (const candidate of candidates) {
    try {
      const pkg = JSON.parse(fs.readFileSync(candidate, 'utf8')) as { version?: unknown };
      if (typeof pkg.version === 'string' && pkg.version.length > 0) return pkg.version;
    } catch {
      // Candidate absent or unreadable — try the next one.
    }
  }
  return null;
}

function readBuildInfo(distDir: string, distExists: boolean): DoctorBuildInfo {
  const fromEnv = (process.env['ARCHGUARD_BUILD_COMMIT'] ?? '').trim();
  const distMtime = distExists ? fs.statSync(distDir).mtime.toISOString() : null;
  if (fromEnv.length > 0) {
    return { commit: fromEnv, source: 'env', distMtime };
  }
  return {
    commit: null,
    source: 'not-checked',
    distMtime,
    reason: 'ARCHGUARD_BUILD_COMMIT is not set; build commit was not checked',
  };
}

function checkSymbols(distDir: string, distExists: boolean): DoctorSymbolResult[] {
  const sources = new Map<string, string>();
  if (distExists) {
    for (const relative of SYMBOL_SOURCE_FILES) {
      try {
        sources.set(relative, fs.readFileSync(path.join(distDir, relative), 'utf8'));
      } catch {
        // Absent file: no symbol can be present there, and its absence from
        // `where` is itself the reading.
      }
    }
  }

  return KEY_SYMBOLS.map((spec) => {
    const pattern = declarationPattern(spec);
    const where: string[] = [];
    for (const [relative, content] of sources) {
      if (pattern.test(content)) where.push(relative);
    }
    return {
      name: spec.name,
      kind: spec.kind,
      required: spec.required,
      present: where.length > 0,
      where,
    };
  });
}

/**
 * Build the report and the exit code. Pure with respect to the filesystem under
 * `distOption`; exported so tests can assert the codes without a subprocess.
 */
export function evaluateDoctor(distOption?: string): DoctorOutcome {
  const distDir = distOption
    ? path.resolve(distOption)
    : fileURLToPath(new URL('../../', import.meta.url));

  const distExists = fs.existsSync(distDir) && fs.statSync(distDir).isDirectory();
  const symbols = checkSymbols(distDir, distExists);

  let status: DoctorReport['status'];
  if (!distExists) {
    status = 'doctor=missing-dist';
  } else if (symbols.some((symbol) => symbol.required && !symbol.present)) {
    status = 'doctor=missing-symbols';
  } else {
    status = 'ok';
  }

  return {
    report: {
      status,
      version: readPackageVersion(distDir),
      build: readBuildInfo(distDir, distExists),
      symbols,
      dist: distDir,
    },
    exitCode: status === 'ok' ? 0 : 1,
  };
}

function formatDoctorReport(report: DoctorReport): string {
  const lines = [
    `version: ${report.version ?? 'unknown'}`,
    `build: commit=${report.build.commit ?? 'null'} source=${report.build.source} distMtime=${report.build.distMtime ?? 'null'}`,
  ];
  if (report.build.reason) lines.push(`build reason: ${report.build.reason}`);
  for (const symbol of report.symbols) {
    const mark = symbol.present ? 'present' : 'MISSING';
    const where = symbol.where.length > 0 ? ` (${symbol.where.join(', ')})` : '';
    const required = symbol.required ? 'required' : 'optional';
    lines.push(`symbol ${symbol.name} [${symbol.kind}, ${required}]: ${mark}${where}`);
  }
  lines.push(`status: ${report.status}`);
  return lines.join('\n');
}

export function createDoctorCommand(): Command {
  const cmd = new Command('doctor');

  cmd
    .description('Verify a built dist: version, build identity, and key symbol presence')
    .option('--json', 'Emit a machine-readable JSON report on stdout')
    .option('--dist <dir>', 'Dist directory to inspect (default: the dist of this build)')
    .action((options: { json?: boolean; dist?: string }) => {
      const { report, exitCode } = evaluateDoctor(options.dist);

      if (options.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(formatDoctorReport(report));
      }

      // Keep stdout parseable in --json mode: the cause marker goes to stderr.
      if (exitCode !== 0) {
        console.error(report.status);
        process.exit(exitCode);
      }
    });

  return cmd;
}
