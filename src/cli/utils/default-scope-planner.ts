import path from 'path';
import { readFile, stat } from 'node:fs/promises';
import type {
  CLIOptions,
  DiagramConfig,
  WorkspaceScopeDeclaration,
  WorkspaceScopeDeclarationEntry,
} from '@/types/config.js';
import type { DetectedLanguage, LanguageCandidate } from './project-language-detector.js';
import { detectPrimaryLanguage, detectProjectLanguages } from './project-language-detector.js';

export type QueryRole = 'primary' | 'secondary';

export interface PlannedScope {
  language: DetectedLanguage;
  label: string;
  role?: QueryRole;
  sources: string[];
}

interface DiagramOptions {
  formats?: DiagramConfig['formats'];
  exclude?: string[];
}

export async function planDefaultScopes(projectRoot: string): Promise<PlannedScope[]> {
  const candidates = await detectProjectLanguages(projectRoot);
  const rootCounts = new Map<string, number>();

  return candidates.map((candidate, index) => {
    const role: QueryRole = index === 0 ? 'primary' : 'secondary';
    const scopeRoot = selectScopeRoot(candidate, projectRoot);
    const relativeRoot = path.relative(projectRoot, scopeRoot).replace(/\\/g, '/');
    const isProjectRoot = !relativeRoot || relativeRoot === '';
    const base = isProjectRoot ? path.basename(projectRoot) : path.basename(scopeRoot);
    const rootUsage = rootCounts.get(scopeRoot) ?? 0;
    rootCounts.set(scopeRoot, rootUsage + 1);
    const label =
      isProjectRoot && role === 'primary' && rootUsage === 0
        ? base
        : `${base}-${candidate.language}`;

    return {
      language: candidate.language,
      label,
      role,
      sources: [isProjectRoot ? '.' : relativeRoot],
    };
  });
}

export async function planDefaultDiagrams(
  projectRoot: string,
  options?: DiagramOptions
): Promise<DiagramConfig[]> {
  const scopes = await planDefaultScopes(projectRoot);
  return scopes.flatMap((scope) => createScopeDiagrams(scope, options));
}

export function createProjectRootLanguageDiagrams(
  projectRoot: string,
  language: DetectedLanguage,
  options?: DiagramOptions & { label?: string; role?: QueryRole; source?: string }
): DiagramConfig[] {
  const label = options?.label ?? path.basename(projectRoot);
  const source = options?.source ?? '.';
  return createScopeDiagrams(
    {
      language,
      label,
      role: options?.role,
      sources: [source],
    },
    options
  );
}

function createScopeDiagrams(scope: PlannedScope, options?: DiagramOptions): DiagramConfig[] {
  const common: Partial<DiagramConfig> = {
    language: scope.language,
    ...(options?.formats !== undefined && { formats: options.formats }),
    ...(options?.exclude !== undefined && { exclude: options.exclude }),
    ...(scope.role ? { queryRole: scope.role } : {}),
  };

  if (scope.language === 'go') {
    return [
      {
        ...common,
        name: `${scope.label}/overview/package`,
        sources: scope.sources,
        level: 'package',
        languageSpecific: {
          atlas: {
            enabled: true,
            functionBodyStrategy: 'selective',
            excludeTests: true,
          },
        },
      } as DiagramConfig,
    ];
  }

  return [
    {
      ...common,
      name: `${scope.label}/overview/package`,
      sources: scope.sources,
      level: 'package',
    } as DiagramConfig,
    {
      ...common,
      name: `${scope.label}/class/all-classes`,
      sources: scope.sources,
      level: 'class',
    } as DiagramConfig,
  ];
}

function selectScopeRoot(candidate: LanguageCandidate, projectRoot: string): string {
  if (candidate.language === 'cpp') {
    return projectRoot;
  }

  return candidate.roots[0] ?? projectRoot;
}

// ---------------------------------------------------------------------------
// Workspace scope declaration (`analyze --all` / `--from-workspace`)
// ---------------------------------------------------------------------------
//
// A consumer repository declares its analysis scopes once, in
// `<projectRoot>/.archguard/scopes.json`, instead of teaching every caller
// (e.g. quay's runner) a hard-coded path table. The reader is deliberately
// fail-closed and named: no recursive discovery, no guessing, and every
// failure carries a stable CAUSE code so a caller can act on it mechanically.

/** Stable CAUSE codes surfaced by `analyze --all`. */
export type WorkspaceScopeErrorCode =
  | 'no-workspace-scope-declaration'
  | 'invalid-workspace-scope-declaration'
  | 'scope-source-missing'
  | 'conflicting-source-selection';

/**
 * Named, fail-closed error for the workspace-scope declaration surface.
 * `detail` is the machine-readable key=value tail printed after `CAUSE=<code>`.
 */
export class WorkspaceScopeError extends Error {
  constructor(
    public readonly code: WorkspaceScopeErrorCode,
    public readonly detail?: string
  ) {
    super(detail ? `${code} ${detail}` : code);
    this.name = 'WorkspaceScopeError';
    Error.captureStackTrace?.(this, this.constructor);
  }
}

/**
 * True when the run should select its scopes from
 * `<projectRoot>/.archguard/scopes.json` (`analyze --all` /
 * `analyze --from-workspace`).
 */
export function isWorkspaceScopeAll(cliOptions: Partial<CLIOptions>): boolean {
  return cliOptions.all === true || cliOptions.fromWorkspace === true;
}

/**
 * `--all` owns source selection. Combining it with `-s/--sources` or
 * `--config` would silently merge two source trees, so it is rejected with a
 * named `conflicting-source-selection` error instead.
 */
export function assertNoConflictingWorkspaceScopeSelection(cliOptions: Partial<CLIOptions>): void {
  if (!isWorkspaceScopeAll(cliOptions)) return;
  if (Array.isArray(cliOptions.sources) && cliOptions.sources.length > 0) {
    throw new WorkspaceScopeError('conflicting-source-selection', 'selection=--all+--sources');
  }
  if (cliOptions.config) {
    throw new WorkspaceScopeError('conflicting-source-selection', 'selection=--all+--config');
  }
}

/** Declaration path relative to the project root. */
export const WORKSPACE_SCOPE_DECLARATION_RELATIVE_PATH = '.archguard/scopes.json';
/** Absolute path of the workspace scope declaration for a project root. */
export function workspaceScopeDeclarationPath(projectRoot: string): string {
  return path.join(path.resolve(projectRoot), '.archguard', 'scopes.json');
}

/**
 * Read and validate `<projectRoot>/.archguard/scopes.json`.
 *
 * Throws {@link WorkspaceScopeError} with:
 *  - `no-workspace-scope-declaration` when the file is absent (detail names the
 *    expected absolute path);
 *  - `invalid-workspace-scope-declaration` for unreadable JSON, a missing
 *    `scopes` array, an empty list, a malformed entry, or a duplicate `name`;
 *  - `scope-source-missing` when a declared `sources` path does not exist as a
 *    directory (detail names the scope and the declared path). Validation stops
 *    at the first missing path: no scope is silently re-rooted at the project
 *    root.
 */
export async function loadWorkspaceScopeDeclaration(
  projectRoot: string
): Promise<WorkspaceScopeDeclaration> {
  const declarationPath = workspaceScopeDeclarationPath(projectRoot);
  let raw: string;
  try {
    raw = await readFile(declarationPath, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new WorkspaceScopeError('no-workspace-scope-declaration', `path=${declarationPath}`);
    }
    throw new WorkspaceScopeError(
      'invalid-workspace-scope-declaration',
      `path=${declarationPath} reason=unreadable`
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new WorkspaceScopeError(
      'invalid-workspace-scope-declaration',
      `path=${declarationPath} reason=invalid-json`
    );
  }

  return validateWorkspaceScopeDeclaration(parsed, declarationPath, projectRoot);
}

async function validateWorkspaceScopeDeclaration(
  parsed: unknown,
  declarationPath: string,
  projectRoot: string
): Promise<WorkspaceScopeDeclaration> {
  const invalid = (reason: string): WorkspaceScopeError =>
    new WorkspaceScopeError(
      'invalid-workspace-scope-declaration',
      `path=${declarationPath} reason=${reason}`
    );

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray((parsed as { scopes?: unknown }).scopes)
  ) {
    throw invalid('missing-scopes-array');
  }

  const rawScopes = (parsed as { scopes: unknown[] }).scopes;
  if (rawScopes.length === 0) {
    throw invalid('empty-scopes');
  }

  const seen = new Set<string>();
  const scopes: WorkspaceScopeDeclarationEntry[] = [];
  for (let index = 0; index < rawScopes.length; index++) {
    const candidate = rawScopes[index];
    if (!candidate || typeof candidate !== 'object') {
      throw invalid(`scope[${index}]-not-an-object`);
    }
    const { name, sources } = candidate as { name?: unknown; sources?: unknown };
    if (typeof name !== 'string' || name.trim() === '') {
      throw invalid(`scope[${index}]-missing-name`);
    }
    if (seen.has(name)) {
      throw invalid(`duplicate-scope-name=${name}`);
    }
    seen.add(name);
    if (
      !Array.isArray(sources) ||
      sources.length === 0 ||
      !sources.every((source) => typeof source === 'string' && source.trim() !== '')
    ) {
      throw invalid(`scope=${name}-missing-sources`);
    }
    scopes.push({ name, sources: sources as string[] });
  }

  const root = path.resolve(projectRoot);
  for (const scope of scopes) {
    for (const source of scope.sources) {
      let isDirectory = false;
      try {
        isDirectory = (await stat(path.resolve(root, source))).isDirectory();
      } catch {
        isDirectory = false;
      }
      if (!isDirectory) {
        throw new WorkspaceScopeError('scope-source-missing', `scope=${scope.name} path=${source}`);
      }
    }
  }

  return { scopes };
}

/**
 * Turn a validated workspace scope declaration into diagram configs.
 *
 * Each declared scope yields the same package + class diagram pair the default
 * planner emits, namespaced by the scope `name` (e.g. `api/overview/package`)
 * and carrying the declared `sources` unchanged (the caller resolves them
 * against the project root). The first declared scope is the primary query
 * scope; the rest are secondary.
 *
 * Language is detected per scope from its first source; when detection yields
 * nothing (or the source cannot be scanned) it falls back to TypeScript.
 */
export async function planWorkspaceScopeDiagrams(
  declaration: WorkspaceScopeDeclaration,
  projectRoot: string,
  options?: DiagramOptions
): Promise<DiagramConfig[]> {
  const root = path.resolve(projectRoot);
  const diagrams: DiagramConfig[] = [];

  for (let index = 0; index < declaration.scopes.length; index++) {
    const scope = declaration.scopes[index];
    const language = await detectScopeLanguage(root, scope);
    diagrams.push(
      ...createScopeDiagrams(
        {
          language,
          label: scope.name,
          role: index === 0 ? 'primary' : 'secondary',
          sources: scope.sources,
        },
        options
      )
    );
  }

  return diagrams;
}

async function detectScopeLanguage(
  projectRoot: string,
  scope: WorkspaceScopeDeclarationEntry
): Promise<DetectedLanguage> {
  try {
    const candidate = await detectPrimaryLanguage(path.resolve(projectRoot, scope.sources[0]));
    return candidate?.language ?? 'typescript';
  } catch {
    return 'typescript';
  }
}
