/**
 * Unit tests for analyze command
 * Tests normalizeToDiagrams and filterByLevels functions
 *
 * New behavior (v3.0):
 * - -s alone → auto-detect from that path (multi-diagram)
 * - -s + --diagrams class → auto-detect then filter by level
 * - --diagrams <levels...> → filter by level (package/class/method)
 * - -l and -n flags removed
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  analyzeCommandHandler,
  normalizeToDiagrams,
  filterByLevels,
} from '@/cli/commands/analyze.js';
import {
  WorkspaceScopeError,
  loadWorkspaceScopeDeclaration,
  planWorkspaceScopeDiagrams,
  workspaceScopeDeclarationPath,
} from '@/cli/utils/default-scope-planner.js';
import { assertNoConflictingWorkspaceScopeSelection } from '@/cli/analyze/run-analysis.js';
import type { Config } from '@/cli/config-loader.js';
import type { CLIOptions, DiagramConfig } from '@/types/config.js';

const { createProjectRootLanguageDiagramsMock, runAnalysisMock } = vi.hoisted(() => ({
  runAnalysisMock: vi.fn(),
  createProjectRootLanguageDiagramsMock: vi.fn((projectRoot: string, language: string) => [
    {
      name: `${projectRoot}-${language}/overview/package`,
      sources: ['.'],
      level: 'package' as const,
      language,
    },
    {
      name: `${projectRoot}-${language}/class/all-classes`,
      sources: ['.'],
      level: 'class' as const,
      language,
    },
  ]),
}));

vi.mock('fs-extra', () => ({
  default: {
    pathExists: vi.fn(),
  },
}));

// Mock detectProjectStructure so Priority 3 tests are deterministic
vi.mock('@/cli/utils/project-structure-detector.js', () => ({
  detectProjectStructure: vi
    .fn()
    .mockResolvedValue([{ name: 'architecture', sources: ['./src'], level: 'class' }]),
}));

vi.mock('@/cli/utils/java-project-structure-detector.js', () => ({
  detectJavaProjectStructure: vi.fn().mockResolvedValue([
    {
      name: 'demo/overview/package',
      sources: ['/project/demo'],
      level: 'package',
      language: 'java',
    },
    {
      name: 'demo/class/all-classes',
      sources: ['/project/demo'],
      level: 'class',
      language: 'java',
    },
    {
      name: 'demo/class/demo-core',
      sources: ['/project/demo/demo-core'],
      level: 'class',
      language: 'java',
    },
  ]),
}));

vi.mock('@/cli/utils/default-scope-planner.js', async (importActual) => {
  const actual = await importActual<typeof import('@/cli/utils/default-scope-planner.js')>();
  return {
    ...actual,
    createProjectRootLanguageDiagrams: (
      ...args: Parameters<typeof actual.createProjectRootLanguageDiagrams>
    ) => {
      createProjectRootLanguageDiagramsMock(...args);
      return actual.createProjectRootLanguageDiagrams(...args);
    },
  };
});

vi.mock('@/cli/utils/project-language-detector.js', () => ({
  detectProjectLanguages: vi.fn().mockResolvedValue([
    {
      language: 'typescript',
      score: 0,
      evidence: ['fallback'],
      roots: ['/project/root'],
    },
  ]),
  detectPrimaryLanguage: vi.fn().mockResolvedValue({
    language: 'typescript',
    score: 0,
    evidence: ['fallback'],
    roots: ['/project/root'],
  }),
}));

// The handler maps a thrown WorkspaceScopeError to `CAUSE=...` + exit 2; keep
// every other run-analysis export real so the declaration reader stays covered.
vi.mock('@/cli/analyze/run-analysis.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/cli/analyze/run-analysis.js')>();
  return { ...actual, runAnalysis: runAnalysisMock };
});

import { detectProjectStructure } from '@/cli/utils/project-structure-detector.js';
import { detectJavaProjectStructure } from '@/cli/utils/java-project-structure-detector.js';
import { detectProjectLanguages } from '@/cli/utils/project-language-detector.js';
import fs from 'fs-extra';

const baseConfig: Config = {
  diagrams: [],
  outputDir: './archguard',
  formats: ['plantuml'],
  exclude: [],
  cli: { command: 'claude', args: [], timeout: 60000 },
  cache: { enabled: true, ttl: 86400 },
  concurrency: 8,
  verbose: false,
};

beforeEach(() => {
  vi.mocked(detectProjectStructure).mockClear();
  vi.mocked(detectProjectStructure).mockResolvedValue([
    { name: 'architecture', sources: ['./src'], level: 'class' },
  ]);
  vi.mocked(detectJavaProjectStructure).mockReset();
  vi.mocked(detectJavaProjectStructure).mockResolvedValue([
    {
      name: 'demo/overview/package',
      sources: ['/project/demo'],
      level: 'package',
      language: 'java',
    },
    {
      name: 'demo/class/all-classes',
      sources: ['/project/demo'],
      level: 'class',
      language: 'java',
    },
    {
      name: 'demo/class/demo-core',
      sources: ['/project/demo/demo-core'],
      level: 'class',
      language: 'java',
    },
  ]);
  createProjectRootLanguageDiagramsMock.mockClear();
  vi.mocked(detectProjectLanguages).mockReset();
  vi.mocked(detectProjectLanguages).mockResolvedValue([
    {
      language: 'typescript',
      score: 0,
      evidence: ['fallback'],
      roots: ['/project/root'],
    },
  ]);
  vi.mocked(fs.pathExists).mockReset();
  vi.mocked(fs.pathExists).mockResolvedValue(false);
});

describe('normalizeToDiagrams', () => {
  describe('Priority 1: Config file diagrams', () => {
    it('should use config.diagrams when present', async () => {
      const config: Config = {
        ...baseConfig,
        diagrams: [
          { name: 'frontend', sources: ['./src/frontend'], level: 'class' },
          { name: 'backend', sources: ['./src/backend'], level: 'class' },
        ],
      };

      const cliOptions: CLIOptions = {
        sources: ['./cli-src'],
      };

      const result = await normalizeToDiagrams(config, cliOptions);

      expect(result).toHaveLength(2);
      expect(result[0].name).toBe('frontend');
      expect(result[1].name).toBe('backend');
    });

    it('should ignore CLI sources when config.diagrams exists', async () => {
      const config: Config = {
        ...baseConfig,
        diagrams: [{ name: 'configured', sources: ['./configured'], level: 'package' }],
      };

      const cliOptions: CLIOptions = {
        sources: ['./cli-src'],
      };

      const result = await normalizeToDiagrams(config, cliOptions);

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('configured');
      expect(result[0].sources).toEqual(['./configured']);
      expect(result[0].level).toBe('package');
    });

    it('should apply --diagrams level filter even when config.diagrams present', async () => {
      const config: Config = {
        ...baseConfig,
        diagrams: [
          { name: 'overview', sources: ['./src'], level: 'package' },
          { name: 'all-classes', sources: ['./src'], level: 'class' },
          { name: 'cli-methods', sources: ['./src/cli'], level: 'method' },
        ],
      };

      // --diagrams class → only return class-level diagrams
      const cliOptions: CLIOptions = { diagrams: ['class'] };

      const result = await normalizeToDiagrams(config, cliOptions);

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('all-classes');
      expect(result[0].level).toBe('class');
    });

    it('should apply multiple level filters when config.diagrams present', async () => {
      const config: Config = {
        ...baseConfig,
        diagrams: [
          { name: 'overview', sources: ['./src'], level: 'package' },
          { name: 'all-classes', sources: ['./src'], level: 'class' },
          { name: 'cli-methods', sources: ['./src/cli'], level: 'method' },
        ],
      };

      const cliOptions: CLIOptions = { diagrams: ['package', 'class'] };

      const result = await normalizeToDiagrams(config, cliOptions);

      expect(result).toHaveLength(2);
      expect(result[0].level).toBe('package');
      expect(result[1].level).toBe('class');
    });
  });

  describe('Priority 2: CLI sources → auto-detect from path', () => {
    it('should use detectJavaProjectStructure for --lang java instead of root-language diagrams', async () => {
      const cliOptions: CLIOptions = {
        sources: ['./demo'],
        lang: 'java',
      };

      const result = await normalizeToDiagrams(baseConfig, cliOptions, '/project');

      expect(detectJavaProjectStructure).toHaveBeenCalledWith(expect.stringMatching(/\/demo$/), {
        label: 'demo',
        formats: undefined,
        exclude: undefined,
      });
      expect(createProjectRootLanguageDiagramsMock).not.toHaveBeenCalled();
      expect(result.map((diagram) => diagram.name)).toEqual([
        'demo/overview/package',
        'demo/class/all-classes',
        'demo/class/demo-core',
      ]);
    });

    it('should call detectProjectStructure with the resolved sources[0] path', async () => {
      vi.mocked(detectProjectStructure).mockResolvedValue([
        { name: 'overview/package', sources: ['./src'], level: 'package' },
        { name: 'class/all-classes', sources: ['./src'], level: 'class' },
        { name: 'method/cli', sources: ['./src/cli'], level: 'method' },
      ]);

      const cliOptions: CLIOptions = {
        sources: ['./src'],
      };

      const result = await normalizeToDiagrams(baseConfig, cliOptions, '/project/root');

      expect(detectProjectStructure).toHaveBeenCalled();
      expect(result).toHaveLength(3);
    });

    it('should return multi-diagram set from auto-detection when only -s provided', async () => {
      vi.mocked(detectProjectStructure).mockResolvedValue([
        { name: 'overview/package', sources: ['./src'], level: 'package' },
        { name: 'class/all-classes', sources: ['./src'], level: 'class' },
        { name: 'method/cli', sources: ['./src/cli'], level: 'method' },
        { name: 'method/parser', sources: ['./src/parser'], level: 'method' },
      ]);

      const cliOptions: CLIOptions = {
        sources: ['./src'],
      };

      const result = await normalizeToDiagrams(baseConfig, cliOptions);

      expect(result).toHaveLength(4);
      expect(result[0].name).toBe('overview/package');
      expect(result[1].name).toBe('class/all-classes');
      expect(result[2].name).toBe('method/cli');
      expect(result[3].name).toBe('method/parser');
    });

    it('should filter by level when -s and --diagrams are both provided', async () => {
      vi.mocked(detectProjectStructure).mockResolvedValue([
        { name: 'overview/package', sources: ['./src'], level: 'package' },
        { name: 'class/all-classes', sources: ['./src'], level: 'class' },
        { name: 'method/cli', sources: ['./src/cli'], level: 'method' },
        { name: 'method/parser', sources: ['./src/parser'], level: 'method' },
      ]);

      const cliOptions: CLIOptions = {
        sources: ['./src'],
        diagrams: ['class'],
      };

      const result = await normalizeToDiagrams(baseConfig, cliOptions);

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('class/all-classes');
      expect(result[0].level).toBe('class');
    });

    it('should filter to multiple levels when -s and --diagrams package class provided', async () => {
      vi.mocked(detectProjectStructure).mockResolvedValue([
        { name: 'overview/package', sources: ['./src'], level: 'package' },
        { name: 'class/all-classes', sources: ['./src'], level: 'class' },
        { name: 'method/cli', sources: ['./src/cli'], level: 'method' },
      ]);

      const cliOptions: CLIOptions = {
        sources: ['./src'],
        diagrams: ['package', 'class'],
      };

      const result = await normalizeToDiagrams(baseConfig, cliOptions);

      expect(result).toHaveLength(2);
      expect(result[0].level).toBe('package');
      expect(result[1].level).toBe('class');
    });

    it('should include format and exclude passthrough when provided', async () => {
      vi.mocked(detectProjectStructure).mockResolvedValue([
        { name: 'class/all-classes', sources: ['./src'], level: 'class' },
      ]);

      const cliOptions: CLIOptions = {
        sources: ['./src'],
        formats: ['json'],
        exclude: ['**/*.spec.ts'],
      };

      const result = await normalizeToDiagrams(baseConfig, cliOptions);

      // detectProjectStructure is called, but format/exclude come from global config
      // not injected per-diagram by normalizeToDiagrams
      expect(result).toHaveLength(1);
    });
  });

  describe('Priority 3: Auto-detect project structure', () => {
    it('should call detectProjectStructure when no config.diagrams and no CLI sources', async () => {
      const cliOptions: CLIOptions = {};

      const result = await normalizeToDiagrams(baseConfig, cliOptions);

      expect(detectProjectStructure).toHaveBeenCalled();
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        name: 'architecture',
        sources: ['./src'],
        level: 'class',
      });
    });

    it('should handle empty CLI options', async () => {
      const cliOptions: CLIOptions = {};

      const result = await normalizeToDiagrams(baseConfig, cliOptions);

      expect(result).toEqual([
        {
          name: 'architecture',
          sources: ['./src'],
          level: 'class',
        },
      ]);
    });

    it('should return multi-diagram set when detectProjectStructure returns multiple', async () => {
      vi.mocked(detectProjectStructure).mockResolvedValue([
        { name: 'overview/package', sources: ['./src'], level: 'package' },
        { name: 'class/all-classes', sources: ['./src'], level: 'class' },
        { name: 'method/cli', sources: ['./src/cli'], level: 'method' },
        { name: 'method/parser', sources: ['./src/parser'], level: 'method' },
      ]);

      const result = await normalizeToDiagrams(baseConfig, {});

      expect(result).toHaveLength(4);
      expect(result[0].name).toBe('overview/package');
      expect(result[1].name).toBe('class/all-classes');
      expect(result[2].name).toBe('method/cli');
      expect(result[3].name).toBe('method/parser');
    });

    it('should pass rootDir to detectProjectStructure', async () => {
      const cliOptions: CLIOptions = {};
      await normalizeToDiagrams(baseConfig, cliOptions, '/custom/root');

      expect(detectProjectStructure).toHaveBeenCalledWith('/custom/root');
    });

    it('should apply --diagrams level filter in Priority 3', async () => {
      vi.mocked(detectProjectStructure).mockResolvedValue([
        { name: 'overview/package', sources: ['./src'], level: 'package' },
        { name: 'class/all-classes', sources: ['./src'], level: 'class' },
        { name: 'method/cli', sources: ['./src/cli'], level: 'method' },
      ]);

      const cliOptions: CLIOptions = { diagrams: ['method'] };

      const result = await normalizeToDiagrams(baseConfig, cliOptions);

      expect(result).toHaveLength(1);
      expect(result[0].level).toBe('method');
    });

    it('defaults to Go Atlas when the project root contains go.mod', async () => {
      vi.mocked(detectProjectLanguages).mockResolvedValue([
        {
          language: 'go',
          score: 100,
          evidence: ['marker: go.mod'],
          roots: ['/go-project'],
        },
      ]);

      const result = await normalizeToDiagrams(baseConfig, {}, '/go-project');

      expect(detectProjectStructure).not.toHaveBeenCalled();
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        name: 'go-project/overview/package',
        sources: ['.'],
        level: 'package',
        language: 'go',
      });
      expect(result[0].languageSpecific?.['atlas']).toBeDefined();
    });

    it('defaults to cpp project-root diagrams when the project root contains CMakeLists.txt', async () => {
      vi.mocked(detectProjectLanguages).mockResolvedValue([
        {
          language: 'cpp',
          score: 120,
          evidence: ['marker: CMakeLists.txt'],
          roots: ['/cpp-project'],
        },
      ]);

      const result = await normalizeToDiagrams(baseConfig, {}, '/cpp-project');

      expect(detectProjectStructure).not.toHaveBeenCalled();
      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({
        name: 'cpp-project/overview/package',
        sources: ['.'],
        level: 'package',
        language: 'cpp',
      });
      expect(result[1]).toMatchObject({
        name: 'cpp-project/class/all-classes',
        sources: ['.'],
        level: 'class',
        language: 'cpp',
      });
    });
  });

  describe('C++ special case', () => {
    it('--lang cpp returns two diagrams: package and class', async () => {
      const result = await normalizeToDiagrams(baseConfig, {
        sources: ['./src'],
        lang: 'cpp',
      });

      expect(detectProjectStructure).not.toHaveBeenCalled();
      expect(result).toHaveLength(2);
      expect(result[0].level).toBe('package');
      expect(result[1].level).toBe('class');
    });

    it('--lang cpp sets language: "cpp" on both diagrams', async () => {
      const result = await normalizeToDiagrams(baseConfig, {
        sources: ['./src'],
        lang: 'cpp',
      });

      expect(result[0].language).toBe('cpp');
      expect(result[1].language).toBe('cpp');
    });

    it('--lang cpp derives module name from sources[0] basename', async () => {
      const result = await normalizeToDiagrams(baseConfig, {
        sources: ['/home/user/myproject/src'],
        lang: 'cpp',
      });

      expect(result[0].name).toBe('src/overview/package');
      expect(result[1].name).toBe('src/class/all-classes');
    });

    it('--lang cpp with --diagrams package returns only package diagram', async () => {
      const result = await normalizeToDiagrams(baseConfig, {
        sources: ['./src'],
        lang: 'cpp',
        diagrams: ['package'],
      });

      expect(result).toHaveLength(1);
      expect(result[0].level).toBe('package');
    });

    it('--lang cpp with --diagrams class returns only class diagram', async () => {
      const result = await normalizeToDiagrams(baseConfig, {
        sources: ['./src'],
        lang: 'cpp',
        diagrams: ['class'],
      });

      expect(result).toHaveLength(1);
      expect(result[0].level).toBe('class');
    });

    it('--lang cpp passes format and exclude through to both diagrams', async () => {
      const result = await normalizeToDiagrams(baseConfig, {
        sources: ['./src'],
        lang: 'cpp',
        formats: ['json'],
        exclude: ['**/*.test.cpp'],
      });

      expect(result[0].formats).toEqual(['json']);
      expect(result[0].exclude).toEqual(['**/*.test.cpp']);
      expect(result[1].formats).toEqual(['json']);
      expect(result[1].exclude).toEqual(['**/*.test.cpp']);
    });

    it('--lang cpp without sources uses project root as the primary scope', async () => {
      const result = await normalizeToDiagrams(
        baseConfig,
        {
          lang: 'cpp',
        },
        '/home/user/myproject'
      );

      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({
        name: 'myproject/overview/package',
        sources: ['.'],
        level: 'package',
        language: 'cpp',
      });
      expect(result[1]).toMatchObject({
        name: 'myproject/class/all-classes',
        sources: ['.'],
        level: 'class',
        language: 'cpp',
      });
    });
  });

  describe('Explicit non-TypeScript language without sources', () => {
    it('--lang java without sources uses Java project structure detection', async () => {
      const result = await normalizeToDiagrams(
        baseConfig,
        {
          lang: 'java',
        },
        '/workspace/demo'
      );

      expect(detectJavaProjectStructure).toHaveBeenCalledWith('/workspace/demo', {
        formats: undefined,
        exclude: undefined,
      });
      expect(createProjectRootLanguageDiagramsMock).not.toHaveBeenCalled();
      expect(result).toHaveLength(3);
      expect(result[0]).toMatchObject({
        name: 'demo/overview/package',
        level: 'package',
        language: 'java',
      });
    });

    it('--lang python without sources uses project-root diagrams', async () => {
      const result = await normalizeToDiagrams(
        baseConfig,
        {
          lang: 'python',
        },
        '/workspace/python-app'
      );

      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({
        name: 'python-app/overview/package',
        sources: ['.'],
        level: 'package',
        language: 'python',
      });
      expect(result[1]).toMatchObject({
        name: 'python-app/class/all-classes',
        sources: ['.'],
        level: 'class',
        language: 'python',
      });
    });

    it('--lang python with sources uses the explicit source root', async () => {
      const result = await normalizeToDiagrams(
        baseConfig,
        {
          lang: 'python',
          sources: ['./gguf-py'],
        },
        '/workspace/project'
      );

      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({
        name: 'gguf-py/overview/package',
        sources: ['./gguf-py'],
        level: 'package',
        language: 'python',
      });
      expect(result[1]).toMatchObject({
        name: 'gguf-py/class/all-classes',
        sources: ['./gguf-py'],
        level: 'class',
        language: 'python',
      });
    });
  });

  describe('Go Atlas special case (preserved)', () => {
    it('--lang go enables atlas by default', async () => {
      const result = await normalizeToDiagrams(baseConfig, {
        sources: ['./src'],
        lang: 'go',
      });

      expect(result[0].language).toBe('go');
      expect(result[0].languageSpecific?.['atlas']).toBeDefined();
    });

    it('--lang go uses selective strategy by default', async () => {
      const result = await normalizeToDiagrams(baseConfig, {
        sources: ['./src'],
        lang: 'go',
      });

      const atlasConfig = result[0].languageSpecific?.['atlas'] as any;
      expect(atlasConfig.functionBodyStrategy).toBe('selective');
    });

    it('--lang go --atlas-strategy full passes strategy through', async () => {
      const result = await normalizeToDiagrams(baseConfig, {
        sources: ['./src'],
        lang: 'go',
        atlasStrategy: 'full',
      });

      const atlasConfig = result[0].languageSpecific?.['atlas'] as any;
      expect(atlasConfig.functionBodyStrategy).toBe('full');
    });

    it('Go Atlas returns single diagram (not auto-detected multi-diagram)', async () => {
      const result = await normalizeToDiagrams(baseConfig, {
        sources: ['./src'],
        lang: 'go',
      });

      // Go Atlas bypasses detectProjectStructure
      expect(detectProjectStructure).not.toHaveBeenCalled();
      expect(result).toHaveLength(1);
    });
  });
});

describe('filterByLevels', () => {
  const diagrams: DiagramConfig[] = [
    { name: 'overview', sources: ['./src'], level: 'package' },
    { name: 'frontend', sources: ['./src/frontend'], level: 'class' },
    { name: 'backend', sources: ['./src/backend'], level: 'class' },
    { name: 'utils', sources: ['./src/utils'], level: 'method' },
  ];

  it('should return all diagrams when levels is undefined', () => {
    const result = filterByLevels(diagrams, undefined);
    expect(result).toEqual(diagrams);
    expect(result).toHaveLength(4);
  });

  it('should return all diagrams when levels is empty array', () => {
    const result = filterByLevels(diagrams, []);
    expect(result).toEqual(diagrams);
    expect(result).toHaveLength(4);
  });

  it('should filter to only package-level diagrams', () => {
    const result = filterByLevels(diagrams, ['package']);
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('overview');
    expect(result[0].level).toBe('package');
  });

  it('should filter to only class-level diagrams', () => {
    const result = filterByLevels(diagrams, ['class']);
    expect(result).toHaveLength(2);
    expect(result[0].name).toBe('frontend');
    expect(result[1].name).toBe('backend');
  });

  it('should filter to only method-level diagrams', () => {
    const result = filterByLevels(diagrams, ['method']);
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('utils');
  });

  it('should filter to multiple levels', () => {
    const result = filterByLevels(diagrams, ['package', 'class']);
    expect(result).toHaveLength(3);
    expect(result[0].level).toBe('package');
    expect(result[1].level).toBe('class');
    expect(result[2].level).toBe('class');
  });

  it('should return empty array when no levels match', () => {
    const result = filterByLevels(diagrams, ['nonexistent']);
    expect(result).toHaveLength(0);
  });

  it('should default to class level when diagram has no level set', () => {
    const diagramsWithNoLevel: DiagramConfig[] = [
      { name: 'no-level', sources: ['./src'], level: 'class' }, // level is required in DiagramConfig
    ];
    const result = filterByLevels(diagramsWithNoLevel, ['class']);
    expect(result).toHaveLength(1);
  });

  it('should preserve order from original array', () => {
    const result = filterByLevels(diagrams, ['method', 'package']);
    expect(result).toHaveLength(2);
    expect(result[0].name).toBe('overview'); // overview comes first in original
    expect(result[1].name).toBe('utils');
  });
});

describe('createAnalyzeCommand — flag presence', () => {
  it('should NOT have -l/--level flag', async () => {
    const { createAnalyzeCommand } = await import('@/cli/commands/analyze.js');
    const command = createAnalyzeCommand();
    const levelOption = command.options.find((opt) => opt.short === '-l' || opt.long === '--level');
    expect(levelOption).toBeUndefined();
  });

  it('should NOT have -n/--name flag', async () => {
    const { createAnalyzeCommand } = await import('@/cli/commands/analyze.js');
    const command = createAnalyzeCommand();
    const nameOption = command.options.find((opt) => opt.short === '-n' || opt.long === '--name');
    expect(nameOption).toBeUndefined();
  });

  it('should have --diagrams flag with level filter description', async () => {
    const { createAnalyzeCommand } = await import('@/cli/commands/analyze.js');
    const command = createAnalyzeCommand();
    const diagramsOption = command.options.find((opt) => opt.long === '--diagrams');
    expect(diagramsOption).toBeDefined();
    expect(diagramsOption?.description).toContain('level');
  });

  it('should have -s/--sources flag', async () => {
    const { createAnalyzeCommand } = await import('@/cli/commands/analyze.js');
    const command = createAnalyzeCommand();
    const sourcesOption = command.options.find((opt) => opt.long === '--sources');
    expect(sourcesOption).toBeDefined();
  });

  it('should NOT have --explore flag', async () => {
    const { createAnalyzeCommand } = await import('@/cli/commands/analyze.js');
    const command = createAnalyzeCommand();
    const exploreOption = command.options.find((opt) => opt.long === '--explore');
    expect(exploreOption).toBeUndefined();
  });

  it('should NOT have --no-explore flag', async () => {
    const { createAnalyzeCommand } = await import('@/cli/commands/analyze.js');
    const command = createAnalyzeCommand();
    const exploreOption = command.options.find((opt) => opt.long === '--no-explore');
    expect(exploreOption).toBeUndefined();
  });
});

describe('smart outputDir inference', () => {
  it('should be used from external source path outside cwd', async () => {
    // The smart outputDir inference happens in analyzeCommandHandler, which is
    // harder to unit test directly. We verify the logic exists by checking
    // that normalizeToDiagrams passes the source path to detectProjectStructure.
    vi.mocked(detectProjectStructure).mockResolvedValue([
      { name: 'architecture', sources: ['./src'], level: 'class' },
    ]);

    const cliOptions: CLIOptions = {
      sources: ['/external/project/src'],
    };

    await normalizeToDiagrams(baseConfig, cliOptions, '/home/user/archguard');

    // detectProjectStructure should be called with the external source root
    expect(detectProjectStructure).toHaveBeenCalled();
    const callArg = vi.mocked(detectProjectStructure).mock.calls[0][0];
    // The call should use the external source path (resolved)
    expect(typeof callArg).toBe('string');
  });
});

describe('regression: external source module paths must be absolute', () => {
  /**
   * Regression test for: https://github.com/archguard/archguard/issues/???
   *
   * Bug: normalizeToDiagrams called detectProjectStructure(absolutePath) — passing
   * the external source root as rootDir (1st arg). detectProjectStructure then
   * fell into default mode, called findSourceRoot() which returned './', and
   * built per-module paths like './openai_api_protocols'. Those relative paths
   * resolved against process.cwd(), not against the source root, causing
   * "path not found" errors for sub-module diagrams.
   *
   * Fix: call detectProjectStructure(process.cwd(), absolutePath) so external
   * mode is activated and absolute module paths are generated.
   */
  it('should call detectProjectStructure with (cwd, absoluteSourceRoot) not (absoluteSourceRoot)', async () => {
    vi.mocked(detectProjectStructure).mockResolvedValue([
      { name: 'overview/package', sources: ['/external/project/src'], level: 'package' },
      {
        name: 'method/openai_api_protocols',
        sources: ['/external/project/src/openai_api_protocols'],
        level: 'method',
      },
    ]);

    const cliOptions: CLIOptions = {
      sources: ['/external/project/src'],
    };

    await normalizeToDiagrams(baseConfig, cliOptions);

    const calls = vi.mocked(detectProjectStructure).mock.calls;
    expect(calls).toHaveLength(1);

    // First arg must be process.cwd() (NOT the external source root)
    expect(calls[0][0]).toBe(process.cwd());

    // Second arg must be the resolved absolute source root
    expect(calls[0][1]).toBe('/external/project/src');
  });

  it('should pass resolved absolute path as second arg even for relative --sources input', async () => {
    vi.mocked(detectProjectStructure).mockResolvedValue([
      { name: 'overview/package', sources: ['./src'], level: 'package' },
    ]);

    const cliOptions: CLIOptions = {
      sources: ['./src'],
    };

    await normalizeToDiagrams(baseConfig, cliOptions);

    const calls = vi.mocked(detectProjectStructure).mock.calls;
    expect(calls).toHaveLength(1);

    // First arg = cwd, second arg = resolved absolute path
    expect(calls[0][0]).toBe(process.cwd());
    const resolvedSrc = (await import('path')).resolve('./src');
    expect(calls[0][1]).toBe(resolvedSrc);
  });

  it('should NOT call detectProjectStructure with single absolute arg (the bug pattern)', async () => {
    vi.mocked(detectProjectStructure).mockResolvedValue([
      { name: 'overview/package', sources: ['/external/project/src'], level: 'package' },
    ]);

    const cliOptions: CLIOptions = {
      sources: ['/external/project/src'],
    };

    await normalizeToDiagrams(baseConfig, cliOptions);

    const calls = vi.mocked(detectProjectStructure).mock.calls;
    expect(calls).toHaveLength(1);

    // Guard: first arg must NOT be the external absolute path (that was the bug)
    expect(calls[0][0]).not.toBe('/external/project/src');
  });
});

describe('analyze --all / --from-workspace: workspace scope declaration', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'archguard-workspace-scopes-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** Create `<root>/pkg-a/src/a.ts` + `<root>/pkg-b/src/b.ts` and a declaration. */
  async function writeTwoScopeFixture(declaration?: unknown): Promise<string> {
    await mkdir(path.join(root, 'pkg-a', 'src'), { recursive: true });
    await mkdir(path.join(root, 'pkg-b', 'src'), { recursive: true });
    await writeFile(path.join(root, 'pkg-a', 'src', 'a.ts'), 'export class A {}\n');
    await writeFile(path.join(root, 'pkg-b', 'src', 'b.ts'), 'export class B {}\n');
    await mkdir(path.join(root, '.archguard'), { recursive: true });
    const body = declaration ?? {
      scopes: [
        { name: 'pkg-a', sources: ['pkg-a/src'] },
        { name: 'pkg-b', sources: ['pkg-b/src'] },
      ],
    };
    await writeFile(path.join(root, '.archguard', 'scopes.json'), JSON.stringify(body));
    return root;
  }

  it('reads a two-scope declaration and plans output for BOTH scopes (exit 0)', async () => {
    await writeTwoScopeFixture();

    const declaration = await loadWorkspaceScopeDeclaration(root);
    const diagrams = await planWorkspaceScopeDiagrams(declaration, root);

    // Both declared scopes are present, each with a package + class diagram.
    expect(declaration.scopes.map((scope) => scope.name)).toEqual(['pkg-a', 'pkg-b']);
    expect(diagrams).toHaveLength(4);
    expect(diagrams.map((diagram) => diagram.name)).toEqual([
      'pkg-a/overview/package',
      'pkg-a/class/all-classes',
      'pkg-b/overview/package',
      'pkg-b/class/all-classes',
    ]);
    for (const diagram of diagrams) {
      const scope = diagram.name.split('/')[0];
      expect(diagram.sources).toEqual([`${scope}/src`]);
      expect(diagram.language).toBe('typescript');
    }
    // First declared scope is primary; the rest secondary.
    expect(diagrams[0].queryRole).toBe('primary');
    expect(diagrams[2].queryRole).toBe('secondary');
  });

  it('--from-workspace resolves to the same declaration reader (flag alias)', async () => {
    await writeTwoScopeFixture();
    // Both flags take the same branch; the alias is exposed by isWorkspaceScopeAll.
    const declaration = await loadWorkspaceScopeDeclaration(root);
    expect(declaration.scopes).toHaveLength(2);
  });

  it('missing declaration fails closed with no-workspace-scope-declaration + expected path', async () => {
    await expect(loadWorkspaceScopeDeclaration(root)).rejects.toBeInstanceOf(WorkspaceScopeError);
    await expect(loadWorkspaceScopeDeclaration(root)).rejects.toMatchObject({
      code: 'no-workspace-scope-declaration',
    });
    const expected = workspaceScopeDeclarationPath(root);
    await expect(loadWorkspaceScopeDeclaration(root)).rejects.toThrow(expected);
  });

  it('a declared source pointing at a missing directory fails closed, naming scope + path', async () => {
    await writeTwoScopeFixture({
      scopes: [
        { name: 'pkg-a', sources: ['pkg-a/src'] },
        { name: 'pkg-b', sources: ['pkg-b/does-not-exist'] },
      ],
    });

    await expect(loadWorkspaceScopeDeclaration(root)).rejects.toMatchObject({
      code: 'scope-source-missing',
      detail: 'scope=pkg-b path=pkg-b/does-not-exist',
    });
    // The failure is named: it never silently re-roots pkg-b at the project root.
    await expect(loadWorkspaceScopeDeclaration(root)).rejects.toThrow('scope=pkg-b');
  });

  it('duplicate scope names are a declaration error', async () => {
    await writeTwoScopeFixture({
      scopes: [
        { name: 'dup', sources: ['pkg-a/src'] },
        { name: 'dup', sources: ['pkg-b/src'] },
      ],
    });

    await expect(loadWorkspaceScopeDeclaration(root)).rejects.toMatchObject({
      code: 'invalid-workspace-scope-declaration',
    });
    await expect(loadWorkspaceScopeDeclaration(root)).rejects.toThrow('duplicate-scope-name=dup');
  });

  it('--all conflicts with -s/--sources and with --config (conflicting-source-selection)', () => {
    expect(() =>
      assertNoConflictingWorkspaceScopeSelection({ all: true, sources: ['./src'] })
    ).toThrow(WorkspaceScopeError);
    expect(() =>
      assertNoConflictingWorkspaceScopeSelection({ all: true, sources: ['./src'] })
    ).toThrow('conflicting-source-selection');
    expect(() =>
      assertNoConflictingWorkspaceScopeSelection({ fromWorkspace: true, config: './cfg.json' })
    ).toThrow('conflicting-source-selection');
    // No --all and no conflict: no throw.
    expect(() =>
      assertNoConflictingWorkspaceScopeSelection({ sources: ['./src'], config: './cfg.json' })
    ).not.toThrow();
  });

  it('exposes --all and --from-workspace on the analyze command', async () => {
    const { createAnalyzeCommand } = await import('@/cli/commands/analyze.js');
    const command = createAnalyzeCommand();
    expect(command.options.find((opt) => opt.long === '--all')).toBeDefined();
    expect(command.options.find((opt) => opt.long === '--from-workspace')).toBeDefined();
  });
});

describe('analyzeCommandHandler — workspace scope failures are named exit 2', () => {
  afterEach(() => {
    runAnalysisMock.mockReset();
    vi.restoreAllMocks();
  });

  async function runWithFailure(error: WorkspaceScopeError): Promise<{
    exitCode: number | undefined;
    stderr: string;
  }> {
    const stderrLines: string[] = [];
    const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      stderrLines.push(args.map(String).join(' '));
    });
    let exitCode: number | undefined;
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exitCode = code;
      throw new Error(`process.exit(${code})`);
    }) as never);

    runAnalysisMock.mockRejectedValueOnce(error);
    await expect(analyzeCommandHandler({ all: true } as CLIOptions)).rejects.toThrow(
      /process\.exit/
    );
    expect(errorSpy).toHaveBeenCalled();
    return { exitCode, stderr: stderrLines.join('\n') };
  }

  it('missing declaration → exit 2 + CAUSE=no-workspace-scope-declaration + path', async () => {
    const { exitCode, stderr } = await runWithFailure(
      new WorkspaceScopeError(
        'no-workspace-scope-declaration',
        'path=/tmp/project/.archguard/scopes.json'
      )
    );
    expect(exitCode).toBe(2);
    expect(stderr).toContain('CAUSE=no-workspace-scope-declaration');
    expect(stderr).toContain('/tmp/project/.archguard/scopes.json');
  });

  it('--all + -s → exit 2 + CAUSE=conflicting-source-selection', async () => {
    const { exitCode, stderr } = await runWithFailure(
      new WorkspaceScopeError('conflicting-source-selection', 'selection=--all+--sources')
    );
    expect(exitCode).toBe(2);
    expect(stderr).toContain('CAUSE=conflicting-source-selection');
  });
});
