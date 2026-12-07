import path from 'path';
import { globby } from 'globby';
import { ConfigLoader } from '../config-loader.js';
import type { Config } from '../config-loader.js';
import type { CLIOptions, DiagramConfig } from '@/types/config.js';
import type { GlobalConfig } from '@/types/config.js';
import type { ProgressReporterLike } from '../progress/index.js';
import { globalEntityTypeRegistry } from '@/core/entity-type-registry.js';
import { DiagramProcessor } from '../processors/diagram-processor.js';
import { DiagramIndexGenerator } from '../utils/diagram-index-generator.js';
import { ParseCache } from '@/parser/parse-cache.js';
import { persistQueryScopes } from '../query/query-artifacts.js';
import type { QueryScopeEntry } from '../query/query-manifest.js';
import {
  readManifest,
  writeManifest,
  mergeManifest,
  cleanStaleDiagrams,
} from '../cache/diagram-manifest.js';
import { filterByLevels, normalizeToDiagrams } from './normalize-to-diagrams.js';
import {
  WorkspaceScopeError,
  loadWorkspaceScopeDeclaration,
  planWorkspaceScopeDiagrams,
} from '../utils/default-scope-planner.js';
import type { DiagramResult } from '../processors/diagram-processor.js';
import { TestAnalyzer } from '@/analysis/test-analyzer.js';
import { writeTestOutput } from '../utils/test-output-writer.js';
import { loadProjectSemanticsSidecar } from '@/analysis/project-semantics-loader.js';
import {
  PROJECT_SEMANTICS_VERSION,
  mergeProjectSemantics,
  type ProjectSemantics,
} from '@/types/extensions/project-semantics.js';
import { appendMetricsHistory } from '../metrics-history-writer.js';
import { buildArchIndex } from '@/core/query/arch-index-builder.js';
import {
  computePackageFanMetricsFromRelations,
  computeCycleMetrics,
  extractPackageName,
} from '../mcp/tools/package-metrics-tools.js';
import {
  hasParserRuntimeEnvOverride,
  runtimeDiagnosticVisible,
  selectParserBackendFor,
  type SelectParserBackendOptions,
} from '@/plugins/shared/parser-runtime.js';
import { createLanguagePlugin } from '@/plugins/plugin-factory.js';
import { ProcessParseWorkerPools } from '@/parser/process-parse-worker-pools.js';
import type { ParseWorkerLanguage } from '@/parser/parse-worker-pool.js';
import type { ArchJSON } from '@/types/index.js';
import { computeArchHealth } from './arch-health.js';
import type { ArchHealthOutcome } from './arch-health.js';
import { DEFAULT_EXCLUDE_PATTERNS } from '../utils/default-excludes.js';
import { realpathOrSelf } from '../processors/arch-json-utils.js';

// Re-exported for the CLI handler (named CAUSE → exit 2) and for tests.
export {
  WorkspaceScopeError,
  loadWorkspaceScopeDeclaration,
  planWorkspaceScopeDiagrams,
  workspaceScopeDeclarationPath,
} from '../utils/default-scope-planner.js';
export type { WorkspaceScopeErrorCode } from '../utils/default-scope-planner.js';

/**
 * Load and initialize the plugin for a language, injecting the parser backend
 * selected by the per-language runtime resolver (TASK-39).
 *
 * There is deliberately NO language-plugin→TypeScript fallback here: a failed
 * Go/Java/Python/C++/Kotlin initialization surfaces as an explicit
 * language-specific error (e.g. ParserInitializationError) and is never
 * silently analyzed as TypeScript.
 */
export async function loadPluginForLanguage(
  language: string,
  workspaceRoot: string,
  parserRuntime: SelectParserBackendOptions = {}
): Promise<import('@/core/interfaces/language-plugin.js').ILanguagePlugin> {
  let plugin: import('@/core/interfaces/language-plugin.js').ILanguagePlugin;

  if (
    language === 'go' ||
    language === 'java' ||
    language === 'python' ||
    language === 'cpp' ||
    language === 'kotlin'
  ) {
    plugin = await createLanguagePlugin(language, parserRuntime);
  } else {
    const { TypeScriptPlugin } = await import('@/plugins/typescript/index.js');
    plugin = new TypeScriptPlugin();
  }
  await plugin.initialize?.({ workspaceRoot });
  if (plugin.metadata?.customEntityTypes) {
    for (const decl of plugin.metadata.customEntityTypes) {
      globalEntityTypeRegistry.register(decl);
    }
  }
  return plugin;
}

export interface RunAnalysisOptions {
  sessionRoot: string;
  workDir: string;
  cliOptions: Partial<CLIOptions>;
  reporter: ProgressReporterLike;
  parseWorkerPools?: ProcessParseWorkerPools;
}

/** One line per persisted scope: key, kind/role, entity count, sources. */
export function formatScopeTable(entries: QueryScopeEntry[]): string[] {
  return entries.map((entry) => {
    const kind = entry.role ? `${entry.kind}/${entry.role}` : entry.kind;
    return `${entry.key}  ${kind}  ${entry.entityCount} entities  ${entry.sources.join(', ')}`;
  });
}

export interface RunAnalysisResult {
  config: Config;
  diagrams: DiagramConfig[];
  results: DiagramResult[];
  queryScopesPersisted: number;
  persistedScopeKeys: string[];
  /**
   * Manifest entries returned by `persistQueryScopes` (key, sources, entityCount,
   * kind, role). Optional for backward compatibility with partial results.
   */
  persistedScopes?: QueryScopeEntry[];
  /** Non-fatal input problems (e.g. sources ignored because config.diagrams is set). */
  warnings?: string[];
  hasDiagramFailures: boolean;
  /**
   * Last parsed ArchJSON from the processing run (primary scope preferred).
   * Null when no diagram was parsed or all groups failed. Optional for
   * backward compatibility with callers that construct partial results.
   */
  lastArchJson?: ArchJSON | null;
  /**
   * Arch-health snapshot computed by this run. Present only when
   * `cliOptions.archHealth` was set and an ArchJSON was available.
   */
  archHealth?: ArchHealthOutcome;
}

/**
 * Nearest common ancestor directory of absolute paths. A single path is its own ancestor.
 */
function commonAncestorDir(dirs: string[]): string {
  const split = dirs.map((d) => path.resolve(d).split(path.sep));
  const first = split[0];
  let len = first.length;
  for (const parts of split.slice(1)) {
    let i = 0;
    while (i < len && i < parts.length && parts[i] === first[i]) i++;
    len = i;
  }
  return first.slice(0, len).join(path.sep) || path.sep;
}

function isPartialRun(cliOptions: Partial<CLIOptions>): boolean {
  const hasLevelFilter = Array.isArray(cliOptions.diagrams) && cliOptions.diagrams.length > 0;
  const hasSourceOverride = Array.isArray(cliOptions.sources) && cliOptions.sources.length > 0;
  return hasLevelFilter || hasSourceOverride;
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

/** TypeScript extensions scanned for the advisory coverage check. */
const SOURCE_SCAN_EXTENSIONS = 'ts,tsx';

/** Declaration files are never analyzed as project source. */
const SOURCE_SCAN_EXTRA_EXCLUDES = ['**/*.d.ts'];

/** True when `candidate` is `root` itself or lives below it (both absolute). */
function isPathInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Directories under `rootDir` that contain TypeScript source files outside
 * every registered query-scope source.
 *
 * Returns paths relative to `rootDir`, each with a trailing slash (`shared/`;
 * `.` for files sitting directly in the root), sorted. The built-in default
 * exclusions (node_modules / dist / vendor / archive, test/spec files) and
 * `.d.ts` are applied so files the parsers never analyze cannot produce a
 * false warning.
 */
export async function findUncoveredSourceDirectories(
  rootDir: string,
  scopeSources: readonly string[],
  excludePatterns: readonly string[] = DEFAULT_EXCLUDE_PATTERNS
): Promise<string[]> {
  const root = realpathOrSelf(path.resolve(rootDir));
  const coverageRoots = scopeSources.map((source) => realpathOrSelf(path.resolve(root, source)));
  if (coverageRoots.length === 0) return [];

  const ignore = [...new Set([...excludePatterns, ...SOURCE_SCAN_EXTRA_EXCLUDES])]
    .filter((pattern) => !pattern.startsWith('!'))
    .map((pattern) => `!${pattern}`);
  const rootGlob = root.replace(/\\/g, '/');

  let files: string[];
  try {
    files = await globby([`${rootGlob}/**/*.{${SOURCE_SCAN_EXTENSIONS}}`, ...ignore], {
      absolute: true,
      onlyFiles: true,
      followSymbolicLinks: false,
    });
  } catch {
    return [];
  }

  const uncoveredDirs = new Set<string>();
  for (const file of files) {
    const absolute = realpathOrSelf(path.resolve(file));
    if (coverageRoots.some((coverage) => isPathInside(coverage, absolute))) continue;
    const relativeDir = path.dirname(path.relative(root, absolute)).replace(/\\/g, '/');
    uncoveredDirs.add(relativeDir === '.' ? '.' : `${relativeDir}/`);
  }
  return [...uncoveredDirs].sort();
}

/** One-line advisory naming the TypeScript directories no query scope covers. */
export function formatUncoveredSourceWarning(dirs: string[]): string {
  const noun = dirs.length === 1 ? 'directory is' : 'directories are';
  return (
    `[analyze] ${dirs.length} TypeScript source ${noun} not covered by any registered query scope: ` +
    `${dirs.join(', ')}. Files there are absent from the diagrams and duplicate detection; ` +
    'add them with -s/--sources or config.diagrams if they are production source.'
  );
}

/**
 * Build the manifest's per-diagram artifact map from successful results.
 * Diagrams that wrote no source artifact are omitted.
 */
function collectDiagramOutputs(results: DiagramResult[]): Record<string, string[]> {
  const outputs: Record<string, string[]> = {};
  for (const result of results) {
    if (Array.isArray(result.outputs) && result.outputs.length > 0) {
      outputs[result.name] = result.outputs;
    }
  }
  return outputs;
}

export async function runAnalysis(options: RunAnalysisOptions): Promise<RunAnalysisResult> {
  const { sessionRoot, workDir, cliOptions, reporter } = options;
  const workspaceAll = isWorkspaceScopeAll(cliOptions);
  if (workspaceAll) {
    // Fail before any config/diagram work so the caller gets a clean exit 2.
    assertNoConflictingWorkspaceScopeSelection(cliOptions);
  }
  reporter.start('Loading configuration...');

  const configLoader = new ConfigLoader(sessionRoot);
  const configOverrides = buildConfigOverrides(cliOptions, workDir, sessionRoot);
  const config = await configLoader.load(configOverrides, cliOptions.config);
  const archguardDir = config.workDir || workDir;
  const mergedProjectSemantics = await resolveProjectSemantics(config, archguardDir);
  config.projectSemantics = mergedProjectSemantics;
  reporter.succeed('Configuration loaded');

  const warnings: string[] = [];
  let plannedDiagrams: DiagramConfig[];
  if (workspaceAll) {
    // `--all` reads only the workspace declaration: no config.diagrams, no
    // recursive discovery, no guessing. Validation (missing file / missing
    // source) throws a named WorkspaceScopeError before any analysis starts.
    const declaration = await loadWorkspaceScopeDeclaration(sessionRoot);
    plannedDiagrams = filterByLevels(
      await planWorkspaceScopeDiagrams(declaration, sessionRoot, {
        formats: cliOptions.formats,
        exclude: cliOptions.exclude,
      }),
      cliOptions.diagrams
    );
  } else {
    plannedDiagrams = await normalizeToDiagrams(
      config,
      cliOptions as CLIOptions,
      sessionRoot,
      (message) => {
        warnings.push(message);
        reporter.warn(message);
      }
    );
  }
  const selectedDiagrams = plannedDiagrams.map((diagram) => ({
    ...diagram,
    sources: diagram.sources.map((source) => path.resolve(sessionRoot, source)),
  }));
  reporter.info(`Found ${selectedDiagrams.length} diagram(s) to generate`);

  if (selectedDiagrams.length === 0) {
    return {
      config,
      diagrams: [],
      results: [],
      queryScopesPersisted: 0,
      persistedScopeKeys: [],
      persistedScopes: [],
      warnings,
      hasDiagramFailures: false,
      lastArchJson: null,
    };
  }

  const cacheDir = config.cache?.dir || path.join(config.workDir || '.archguard', 'cache');
  const outputDir = config.outputDir || path.join(config.workDir || '.archguard', 'output');
  const partial = isPartialRun(cliOptions);
  const existingManifest = await readManifest(cacheDir);
  if (existingManifest && !partial) {
    const currentNames = selectedDiagrams.map((d) => d.name);
    const stale = await cleanStaleDiagrams(currentNames, existingManifest, outputDir);
    if (stale.length > 0 && config.verbose) {
      reporter.info(`Cleaned ${stale.length} stale diagram(s): ${stale.join(', ')}`);
    }
  }

  const parseCache = new ParseCache();
  const poolRegistry = options.parseWorkerPools ?? new ProcessParseWorkerPools();
  const ownsPools = options.parseWorkerPools === undefined;
  const language = (selectedDiagrams[0]?.language ?? 'typescript') as ParseWorkerLanguage;
  const runtimeConfig = config as Config & Pick<GlobalConfig, 'parserRuntime' | 'nativeModuleRoot'>;
  let parserRuntime: 'native' | 'wasm';
  if (language === 'typescript') {
    parserRuntime = 'native';
  } else {
    const selection = await selectParserBackendFor(language, {
      policy: hasParserRuntimeEnvOverride() ? undefined : runtimeConfig.parserRuntime,
      policySource:
        !hasParserRuntimeEnvOverride() && runtimeConfig.parserRuntime ? 'config' : undefined,
      nativeModuleRoot: runtimeConfig.nativeModuleRoot,
    });
    parserRuntime = selection.runtime;
    // TASK-43: effective-runtime visibility — verbose mode, or any fallback event
    // even non-verbose. Via the reporter: stderr in MCP mode, never stdout.
    if (runtimeDiagnosticVisible(config.verbose === true, selection)) {
      reporter.info(selection.diagnostic);
    }
  }
  const parseWorkerPool = poolRegistry.get({
    language,
    runtime: parserRuntime,
    workspaceRoot: sessionRoot,
    concurrency: config.concurrency,
  });
  const processor = new DiagramProcessor({
    diagrams: selectedDiagrams,
    globalConfig: config as unknown as GlobalConfig,
    progress: reporter,
    parseCache,
    parseWorkerPool,
    parserRuntime,
  });

  let results: DiagramResult[];
  try {
    results = await processor.processAll();
  } finally {
    if (ownsPools) await poolRegistry.terminate();
  }

  // Test analysis — invoked when --include-tests or --tests-only is set
  if (cliOptions.includeTests || cliOptions.testsOnly) {
    const archJson = processor.getLastArchJson();
    if (archJson) {
      try {
        reporter.start('Running test analysis...');
        const language = archJson.language ?? 'typescript';
        const workspaceRoot = archJson.workspaceRoot ?? sessionRoot;
        // parserRuntime/nativeModuleRoot are optional GlobalConfig extensions
        // (src/types/config-global.ts); the zod file schema does not strip
        // them when a Config object is constructed programmatically.
        const runtimeConfig = config as Config &
          Pick<GlobalConfig, 'parserRuntime' | 'nativeModuleRoot'>;
        const plugin = await loadPluginForLanguage(language, workspaceRoot, {
          // Canonical env policy (ARCHGUARD_PARSER_RUNTIME) takes precedence
          // over the config value when set.
          policy: hasParserRuntimeEnvOverride() ? undefined : runtimeConfig.parserRuntime,
          policySource:
            !hasParserRuntimeEnvOverride() && runtimeConfig.parserRuntime ? 'config' : undefined,
          nativeModuleRoot: runtimeConfig.nativeModuleRoot,
          // TASK-43: surface diagnostics through the reporter (stderr in MCP mode,
          // never MCP stdout) when verbose OR on any fallback event.
          onDiagnostic: (line, sel) => {
            if (runtimeDiagnosticVisible(config.verbose === true, sel)) reporter.info(line);
          },
        });
        const analyzer = new TestAnalyzer();
        const testAnalysis = await analyzer.analyze(archJson, plugin, {
          workspaceRoot,
          testSources: cliOptions.testSources?.map((source) => path.resolve(sessionRoot, source)),
          projectSemantics: mergedProjectSemantics,
        });

        // Attach result to archJson extensions
        if (!archJson.extensions) {
          archJson.extensions = {};
        }
        archJson.extensions.testAnalysis = testAnalysis;

        // Persist testAnalysis to a standalone query file so MCP tools can read it
        // (arch.json extensions are not reliably updated after processAll in multi-source runs)
        const queryDir = path.join(config.workDir || workDir, 'query');
        await import('fs-extra').then((fs) =>
          fs.default.outputJson(path.join(queryDir, 'test-analysis.json'), testAnalysis, {
            spaces: 2,
          })
        );

        // Write test output files
        const testOutputDir = config.outputDir || path.join(config.workDir || workDir, 'output');
        await writeTestOutput(testAnalysis, testOutputDir);

        // Generate coverage heatmap
        await processor.generateTestCoverageHeatmap(testAnalysis, archJson, testOutputDir);

        reporter.succeed(
          `Test analysis complete: ${testAnalysis.metrics.totalTestFiles} test files found`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        reporter.warn(`[test-analysis] Failed: ${msg}`);
      }
    } else if (config.verbose) {
      reporter.warn('[test-analysis] No ArchJSON available for test analysis');
    }
  }

  const successfulResults = results.filter((r) => r.success);
  const successfulNames = successfulResults.map((r) => r.name);
  if (successfulNames.length > 0) {
    try {
      const outputs = collectDiagramOutputs(successfulResults);
      if (partial) {
        // A partial run only knows about the diagrams it processed: refresh
        // lastRun and merge its entries, but never clean other diagrams' files.
        await mergeManifest(cacheDir, successfulNames, outputDir, outputs);
      } else {
        // Full run: this run's success list is authoritative (stale cleanup for
        // diagrams that disappeared already ran above).
        await writeManifest(cacheDir, successfulNames, outputDir, outputs);
      }
    } catch (err) {
      if (config.verbose) {
        const msg = err instanceof Error ? err.message : String(err);
        reporter.warn(`[manifest] Failed to write diagram manifest: ${msg}`);
      }
    }
  }

  let persistedScopeKeys: string[] = [];
  let persistedScopes: QueryScopeEntry[] = [];
  let hasArtifactFailures = results.some((r) => !r.success);
  const queryScopes = processor.getQuerySourceGroups();
  if (queryScopes.length > 0) {
    try {
      const preferredGlobalScopeKey = queryScopes.find((scope) => scope.role === 'primary')?.key;
      const entries = await persistQueryScopes(config.workDir || workDir, queryScopes, {
        preferredGlobalScopeKey,
      });
      persistedScopes = entries;
      persistedScopeKeys = entries.map((entry) => entry.key);
      if (config.verbose) {
        reporter.info(
          `Persisted ${entries.length} query scope(s) to ${config.workDir || workDir}/query/`
        );
        for (const line of formatScopeTable(entries)) reporter.info(line);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      reporter.warn(`[query] Failed to persist query scopes: ${msg}`);
    }
  }

  // Advisory coverage check (gap-analyze-uncovered-source-warning): after the
  // scopes are registered, name the root-level TypeScript directories no scope
  // covers. Auto-detection only recognizes well-known source roots, so loose
  // source trees (e.g. `shared/`, `scripts/`) would otherwise be analyzed by
  // nothing and reported by nothing. Warn only — scope selection is unchanged.
  if (persistedScopes.length > 0) {
    const root = realpathOrSelf(path.resolve(sessionRoot));
    const scopeSources = persistedScopes.flatMap((entry) => entry.sources);
    // The comparison is only meaningful when the registered scopes live under
    // the session root (a `-s /outside/path` run analyzes another project).
    const rootedAtSessionRoot = scopeSources.every((source) =>
      isPathInside(root, realpathOrSelf(path.resolve(root, source)))
    );
    if (rootedAtSessionRoot) {
      try {
        const uncovered = await findUncoveredSourceDirectories(root, scopeSources, [
          ...DEFAULT_EXCLUDE_PATTERNS,
          ...(config.exclude ?? []),
        ]);
        if (uncovered.length > 0) {
          const message = formatUncoveredSourceWarning(uncovered);
          warnings.push(message);
          reporter.warn(message);
        }
      } catch (err) {
        if (config.verbose) {
          const msg = err instanceof Error ? err.message : String(err);
          reporter.warn(`[analyze] Uncovered-source check failed: ${msg}`);
        }
      }
    }
  }

  // Metrics history — append per-analyze package metrics snapshot to JSONL
  {
    const metricsArchJson = processor.getLastArchJson();
    if (metricsArchJson && metricsArchJson.entities && metricsArchJson.relations) {
      try {
        const entityIds = metricsArchJson.entities.map((e) => e.id);
        const allPackageNames = new Set(entityIds.map(extractPackageName));

        const { fanIn, fanOut } = computePackageFanMetricsFromRelations(
          metricsArchJson.relations,
          allPackageNames
        );

        // Same SCC source as archguard_detect_cycles / archguard_get_package_metrics
        const cycles = buildArchIndex(metricsArchJson, '').cycles;
        const cycleMetrics = computeCycleMetrics(cycles, allPackageNames);

        // Count entities per package
        const entityCountByPackage = new Map<string, number>();
        for (const pkg of allPackageNames) {
          entityCountByPackage.set(pkg, 0);
        }
        for (const entityId of entityIds) {
          const pkg = extractPackageName(entityId);
          if (allPackageNames.has(pkg)) {
            entityCountByPackage.set(pkg, (entityCountByPackage.get(pkg) ?? 0) + 1);
          }
        }

        const packages = Array.from(allPackageNames).map((pkg) => {
          const cm = cycleMetrics.get(pkg) ?? { cycleCount: 0, cyclesWith: [] };
          return {
            name: pkg,
            fanIn: fanIn.get(pkg) ?? 0,
            fanOut: fanOut.get(pkg) ?? 0,
            cycleCount: cm.cycleCount,
            entityCount: entityCountByPackage.get(pkg) ?? 0,
          };
        });

        const metricsOutputDir = config.workDir || workDir;
        // getLastArchJson() is the primary scope's ArchJSON; record that scope's identity.
        const metricsScope =
          queryScopes.find((scope) => scope.archJson === metricsArchJson) ??
          queryScopes.find((scope) => scope.role === 'primary') ??
          queryScopes[0];
        const appended = await appendMetricsHistory(packages, metricsOutputDir, {
          scopeKey: metricsScope?.key,
          sources: metricsScope?.sources,
        });

        if (config.verbose) {
          reporter.info(
            appended
              ? `[metrics-history] Appended snapshot for ${packages.length} packages`
              : '[metrics-history] Skipped empty snapshot'
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        reporter.warn(`[metrics-history] Failed to append metrics snapshot: ${msg}`);
      }
    }
  }

  if (results.length > 1) {
    try {
      reporter.start('Generating index...');
      const indexGenerator = new DiagramIndexGenerator(config as unknown as GlobalConfig);
      await indexGenerator.generate(results);
      reporter.succeed('Index generated');
    } catch (err) {
      hasArtifactFailures = true;
      const msg = err instanceof Error ? err.message : String(err);
      reporter.warn(`[index] Failed to generate index: ${msg}`);
    }
  }

  // Git history analysis — invoked when --include-git is set
  if (cliOptions.includeGit) {
    try {
      reporter.start('Analyzing git history...');
      const {
        readGitLogWindow,
        getHeadRef,
        getCurrentBranch,
        isGitRepo,
        getGitRoot: getGitRootFn,
      } = await import('../git-history/git-log-reader.js');
      const { aggregateFileMetrics, aggregatePackageMetrics } =
        await import('../git-history/history-aggregator.js');
      const { writeHistoryArtifacts } = await import('../git-history/history-writer.js');

      // keyRoot: nearest common ancestor of ALL analyzed source dirs — deterministic, unlike
      // the "last ArchJSON" workspaceRoot, which varies with per-scope entity counts.
      const sourceDirs = [...new Set(selectedDiagrams.flatMap((d) => d.sources))];
      const projectRoot = commonAncestorDir(sourceDirs.length > 0 ? sourceDirs : [sessionRoot]);
      if (!isGitRepo(projectRoot)) {
        reporter.warn('[git-history] Not a git repository — skipping git history analysis');
      } else {
        const positiveInt = (v: number | undefined, fallback: number): number =>
          v !== undefined && Number.isInteger(v) && v > 0 ? v : fallback;
        const sinceDays = positiveInt(cliOptions.gitSinceDays, 90);
        const maxCommits = positiveInt(cliOptions.gitMaxCommits, 500);
        const includeMerges = false;
        const granularities: ('package' | 'file')[] = ['package', 'file'];

        const gitRepoRoot = getGitRootFn(projectRoot) ?? projectRoot;
        const relToGit = (abs: string): string =>
          path.relative(gitRepoRoot, abs).replace(/\\/g, '/');
        const keyRoot = relToGit(projectRoot);
        // Every analyzed source dir is its own pathspec, so each source's history is collected
        // (not just one subtree) and nothing else under keyRoot is.
        const pathFilters = [...new Set(sourceDirs.map(relToGit))].sort();
        const {
          commits: rawCommits,
          windowStart,
          windowEnd,
          truncated,
        } = readGitLogWindow(gitRepoRoot, {
          sinceDays,
          maxCommits,
          includeMerges,
          pathFilter: pathFilters.includes('') ? undefined : pathFilters,
        });
        // Keep only files under a collected dir, then make paths relative to keyRoot.
        const underFilter = (p: string): boolean =>
          pathFilters.some((f) => f === '' || p === f || p.startsWith(f + '/'));
        const keyPrefix = keyRoot ? keyRoot + '/' : '';
        const commits = rawCommits.map((c) => ({
          ...c,
          files: c.files
            .filter((f) => underFilter(f.path))
            .map((f) => ({ ...f, path: f.path.slice(keyPrefix.length) })),
        }));
        if (commits.length === 0) {
          reporter.warn(`[git-history] No commits found in the last ${sinceDays} days`);
        } else {
          const fileMetrics = aggregateFileMetrics(commits);
          const packageMetrics = aggregatePackageMetrics(fileMetrics);
          const headRef = getHeadRef(gitRepoRoot);
          const analyzedBranch = getCurrentBranch(gitRepoRoot);
          const manifest = {
            version: '1' as const,
            generatedAt: new Date().toISOString(),
            headRef,
            analyzedBranch,
            sinceDays,
            maxCommits,
            totalCommits: commits.length,
            ...(windowStart && windowEnd ? { windowStart, windowEnd } : {}),
            truncated,
            includeMerges,
            granularities,
            keyRoot,
            pathFilters,
          };
          const artifacts = {
            manifest,
            packageMetrics,
            fileMetrics,
          };
          const archguardDir = config.workDir || workDir;
          await writeHistoryArtifacts(archguardDir, artifacts);
          reporter.succeed(
            `Git history analysis complete: ${commits.length} commits, ${fileMetrics.length} files, ${packageMetrics.length} packages`
          );
          if (truncated) {
            reporter.warn(
              `[git-history] History truncated at maxCommits=${maxCommits}: analyzed window ${windowStart} to ${windowEnd} is shorter than sinceDays=${sinceDays}. Increase --git-max-commits to cover more.`
            );
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      reporter.warn(`[git-history] Failed: ${msg}`);
    }
  }

  const lastArchJson = processor.getLastArchJson();
  let archHealth: ArchHealthOutcome | undefined;
  if (cliOptions.archHealth && lastArchJson) {
    try {
      const scope =
        queryScopes.find((candidate) => candidate.archJson === lastArchJson) ??
        queryScopes.find((candidate) => candidate.role === 'primary');
      archHealth = await computeArchHealth(
        lastArchJson,
        config.workDir || workDir,
        undefined,
        scope ? { scopeKey: scope.key, sources: scope.sources } : {}
      );
      if (!archHealth.persisted) {
        reporter.warn(
          `[arch-health] snapshot not persisted: ${archHealth.reason ?? 'unknown reason'}`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      reporter.warn(`[arch-health] Failed: ${msg}`);
    }
  }

  return {
    config,
    diagrams: selectedDiagrams,
    results,
    queryScopesPersisted: persistedScopeKeys.length,
    persistedScopeKeys,
    persistedScopes,
    warnings,
    hasDiagramFailures: hasArtifactFailures,
    lastArchJson,
    archHealth,
  };
}

function buildConfigOverrides(
  cliOptions: Partial<CLIOptions>,
  workDir: string,
  sessionRoot: string
): Partial<Config> {
  const configOverrides: Partial<Config> = { workDir };
  if (cliOptions.formats && cliOptions.formats.length > 0) {
    configOverrides.formats = cliOptions.formats;
  }
  if (cliOptions.exclude) configOverrides.exclude = cliOptions.exclude;
  if (cliOptions.cache !== undefined) {
    configOverrides.cache = { enabled: cliOptions.cache, ttl: 86400 } as Config['cache'];
  }
  if (cliOptions.cacheDir) {
    configOverrides.cache = {
      enabled: cliOptions.cache ?? true,
      ttl: 86400,
      dir: cliOptions.cacheDir,
    };
  }
  if (cliOptions.concurrency) {
    configOverrides.concurrency = parseInt(String(cliOptions.concurrency), 10);
  }
  if (cliOptions.verbose !== undefined) configOverrides.verbose = cliOptions.verbose;
  if (cliOptions.cliCommand || cliOptions.cliArgs) {
    configOverrides.cli = {
      command: cliOptions.cliCommand || 'claude',
      args: cliOptions.cliArgs ? cliOptions.cliArgs.split(' ') : [],
      timeout: 60000,
    };
  }
  if (cliOptions.mermaidTheme !== undefined || cliOptions.mermaidRenderer !== undefined) {
    configOverrides.mermaid = {
      theme: cliOptions.mermaidTheme,
      renderer: cliOptions.mermaidRenderer,
      transparentBackground: true,
    };
  }
  if (cliOptions.outputDir) configOverrides.outputDir = cliOptions.outputDir;

  if (
    cliOptions.sources &&
    cliOptions.sources.length > 0 &&
    !cliOptions.outputDir &&
    !cliOptions.workDir
  ) {
    const sourcePath = path.resolve(sessionRoot, cliOptions.sources[0]);
    if (!sourcePath.startsWith(sessionRoot)) {
      const SOURCE_ROOT_NAMES = ['src', 'lib', 'app', 'source'];
      const basename = path.basename(sourcePath);
      const projectRoot = SOURCE_ROOT_NAMES.includes(basename)
        ? path.dirname(sourcePath)
        : sourcePath;
      configOverrides.workDir = path.join(projectRoot, '.archguard');
    }
  }

  return configOverrides;
}

const EMPTY_PROJECT_SEMANTICS_DEFAULTS: Partial<ProjectSemantics> = {
  version: PROJECT_SEMANTICS_VERSION,
  nonProductionPatterns: [],
  barrelFiles: [],
  additionalTestPatterns: [],
  customAssertionPatterns: [],
};

async function resolveProjectSemantics(
  config: Config,
  archguardDir: string
): Promise<Partial<ProjectSemantics>> {
  const sidecarSemantics = await loadProjectSemanticsSidecar(archguardDir);

  return mergeProjectSemantics(
    config.projectSemantics,
    sidecarSemantics,
    EMPTY_PROJECT_SEMANTICS_DEFAULTS
  );
}
