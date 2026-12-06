/**
 * Unit tests for the MCP server tool registration.
 *
 * Tests that all 8 tools are registered and each tool resolves its engine
 * per call from projectRoot/scope instead of using session state.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Entity, ArchJSON } from '@/types/index.js';
import { QueryEngine } from '@/cli/query/query-engine.js';
import type { QueryScopeEntry } from '@/cli/query/query-manifest.js';
import type { ArchJSONExtensions } from '@/types/extensions/index.js';
import type { TsModuleGraph } from '@/types/extensions/ts-analysis.js';
import { buildArchIndex } from '@/cli/query/arch-index-builder.js';
import { registerTools, wireParsePoolTeardown } from '@/cli/mcp/mcp-server.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { loadEngine, computeStaleness, type StalenessInfo } from '@/cli/query/engine-loader.js';
import { computeScopeFreshness, StaleDefaultScopeError } from '@/cli/query/scope-freshness.js';
import { ExtensionAccessor } from '@/core/query/extension-accessor.js';

vi.mock('@/cli/query/engine-loader.js', async () => {
  const actual = await vi.importActual<typeof import('@/cli/query/engine-loader.js')>(
    '@/cli/query/engine-loader.js'
  );
  return {
    ...actual,
    loadEngine: vi.fn(),
  };
});

// -- Test fixtures --

function makeEntity(
  id: string,
  name: string,
  type: string = 'class',
  file: string = 'src/foo.ts'
): Entity {
  return {
    id,
    name,
    type: type,
    visibility: 'public',
    members: [],
    sourceLocation: { file, startLine: 1, endLine: 10 },
  };
}

const entities: Entity[] = [
  makeEntity('cm', 'CacheManager', 'class', 'src/cache.ts'),
  makeEntity('dp', 'DiagramProcessor', 'class', 'src/processor.ts'),
  makeEntity('ilp', 'ILanguagePlugin', 'interface', 'src/plugin.ts'),
  makeEntity('tsp', 'TypeScriptPlugin', 'class', 'src/ts-plugin.ts'),
  makeEntity('orphan', 'OrphanClass', 'class', 'src/orphan.ts'),
];

const relations = [
  { id: 'dp->cm', source: 'dp', target: 'cm', type: 'dependency' as const },
  { id: 'dp->ilp', source: 'dp', target: 'ilp', type: 'dependency' as const },
  { id: 'tsp->ilp', source: 'tsp', target: 'ilp', type: 'implementation' as const },
  { id: 'cm->dp', source: 'cm', target: 'dp', type: 'dependency' as const },
];

const scopeEntry: QueryScopeEntry = {
  key: 'test123',
  label: 'src (typescript)',
  language: 'typescript',
  kind: 'parsed',
  sources: ['/project/src'],
  entityCount: 5,
  relationCount: 4,
  hasAtlasExtension: false,
};

function makeArchJson(): ArchJSON {
  return {
    version: '1.1',
    language: 'typescript',
    timestamp: '2026-01-01T00:00:00Z',
    sourceFiles: [],
    entities,
    relations,
  };
}

function createTestEngine(): { engine: QueryEngine; archJson: ArchJSON } {
  const archJson = makeArchJson();
  const archIndex = buildArchIndex(archJson, 'testhash');
  const engine = new QueryEngine({ archJson, archIndex, scopeEntry });
  return { engine, archJson };
}

function wrapEngine(
  { engine, archJson }: { engine: QueryEngine; archJson: ArchJSON },
  staleness?: StalenessInfo
) {
  return {
    engine,
    extensionAccessor: new ExtensionAccessor(archJson),
    scopeEntry,
    relationQueryService: engine.relationQueryService,
    scopeInfo: {
      key: scopeEntry.key,
      label: scopeEntry.label,
      sources: scopeEntry.sources,
      generatedAt: '2026-01-01T00:00:00.000Z',
      ...(staleness ? { staleness } : {}),
    },
    availableScopes: [
      { key: scopeEntry.key, label: scopeEntry.label, entityCount: scopeEntry.entityCount },
    ],
  };
}

/** Build a TS module graph (directory-level) node/edge set. */
function makeTsModuleGraph(
  nodeIds: string[],
  edges: Array<{ from: string; to: string }>
): TsModuleGraph {
  return {
    nodes: nodeIds.map((id) => ({
      id,
      name: id,
      type: 'internal' as const,
      fileCount: 1,
      stats: { classes: 0, interfaces: 0, functions: 0, enums: 0 },
    })),
    edges: edges.map((e) => ({ ...e, strength: 1, importedNames: [] })),
    cycles: [],
  };
}

/** ArchJSON carrying (or deliberately missing) a tsAnalysis.moduleGraph. */
function makeArchJsonWithModuleGraph(
  moduleGraph: TsModuleGraph | undefined,
  language: string = 'typescript'
): ArchJSON {
  const base = makeArchJson();
  return {
    ...base,
    language,
    extensions: moduleGraph ? { tsAnalysis: { version: '1.0', moduleGraph } } : {},
  };
}

/** Wrap an arbitrary ArchJSON into the QueryContext shape loadEngine resolves to. */
function wrapArchJson(archJson: ArchJSON) {
  const archIndex = buildArchIndex(archJson, 'pkg-cycles-test-hash');
  const engine = new QueryEngine({ archJson, archIndex, scopeEntry });
  return wrapEngine({ engine, archJson });
}

// -- Helper to call tools via McpServer --

/**
 * We capture tool registrations by spying on server.tool() and
 * then call the callbacks directly.
 */
function collectTools(
  server: McpServer,
  defaultRoot: string = '/workspace'
): Map<string, Function> {
  const tools = new Map<string, Function>();
  const originalTool = server.tool.bind(server);

  vi.spyOn(server, 'tool').mockImplementation((...args: unknown[]) => {
    // Find the callback (last argument that is a function)
    const name = args[0] as string;
    const cb = args[args.length - 1] as Function;
    tools.set(name, cb);
    // Still register for real
    return (originalTool as Function)(...args);
  });

  registerTools(server, defaultRoot);
  return tools;
}

const loadEngineMock = vi.mocked(loadEngine);

beforeEach(() => {
  loadEngineMock.mockReset();
  loadEngineMock.mockResolvedValue(wrapEngine(createTestEngine()));
});

describe('MCP server tool registration', () => {
  it('registers all 10 tools', () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    expect(tools.size).toBe(10);
    expect(tools.has('archguard_find_entity')).toBe(true);
    expect(tools.has('archguard_get_dependencies')).toBe(true);
    expect(tools.has('archguard_get_dependents')).toBe(true);
    expect(tools.has('archguard_find_implementers')).toBe(true);
    expect(tools.has('archguard_find_subclasses')).toBe(true);
    expect(tools.has('archguard_get_file_entities')).toBe(true);
    expect(tools.has('archguard_detect_cycles')).toBe(true);
    expect(tools.has('archguard_summary')).toBe(true);
    expect(tools.has('archguard_get_atlas_layer')).toBe(true);
    expect(tools.has('archguard_get_package_stats')).toBe(true);
  });
});

describe('archguard_find_entity', () => {
  it('finds entity by name as summary by default', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_find_entity');
    const result = await cb({ name: 'CacheManager' });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].name).toBe('CacheManager');
    expect(parsed[0].members).toBeUndefined();
    expect(parsed[0].methodCount).toBeDefined();
  });

  it('returns empty array when not found', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_find_entity');
    const result = await cb({ name: 'NonExistent' });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toHaveLength(0);
  });

  it('returns full entities when verbose=true', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_find_entity');
    const result = await cb({ name: 'CacheManager', verbose: true });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed[0].name).toBe('CacheManager');
    expect(parsed[0].members).toBeDefined();
  });

  it('loads the engine per call using defaultRoot when projectRoot is omitted', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server, '/workspace/default');

    const cb = tools.get('archguard_find_entity');
    await cb({ name: 'CacheManager' });

    expect(loadEngineMock).toHaveBeenCalledWith('/workspace/default/.archguard', undefined);
  });

  it('passes resolved projectRoot and scope through to loadEngine', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server, '/workspace/default');

    const cb = tools.get('archguard_find_entity');
    await cb({ projectRoot: '../other-project', scope: 'frontend', name: 'CacheManager' });

    expect(loadEngineMock).toHaveBeenCalledWith('/workspace/other-project/.archguard', 'frontend');
  });

  it('adds projectRoot context when no query data exists', async () => {
    loadEngineMock.mockRejectedValueOnce(
      new Error('No query data found. Run `archguard analyze` first.')
    );
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server, '/workspace/default');

    const cb = tools.get('archguard_find_entity');
    const result = await cb({ projectRoot: '/tmp/project', name: 'CacheManager' });

    expect(result.content[0].text).toContain(
      'No query data found at /tmp/project/.archguard/query.'
    );
    expect(result.content[0].text).toContain('archguard_analyze({ projectRoot: "/tmp/project" })');
  });
});

describe('archguard_get_dependencies', () => {
  it('returns dependencies as summary by default', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_dependencies');
    const result = await cb({ name: 'DiagramProcessor', depth: 1 });
    const parsed = JSON.parse(result.content[0].text);
    const names = parsed.map((e: { name: string }) => e.name);
    expect(names).toContain('CacheManager');
    expect(names).toContain('ILanguagePlugin');
    // summary: no members array
    expect('members' in parsed[0]).toBe(false);
    // summary: has summary fields
    expect('methodCount' in parsed[0]).toBe(true);
    expect('fieldCount' in parsed[0]).toBe(true);
    expect('file' in parsed[0]).toBe(true);
  });

  it('returns full entities when verbose=true', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_dependencies');
    const result = await cb({ name: 'DiagramProcessor', depth: 1, verbose: true });
    const parsed = JSON.parse(result.content[0].text);
    expect('members' in parsed[0]).toBe(true);
    expect('methodCount' in parsed[0]).toBe(false);
  });

  it('accepts depth as string (MCP protocol coercion)', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_dependencies');
    const result = await cb({ name: 'DiagramProcessor', depth: '1' });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.map((e: { name: string }) => e.name)).toContain('CacheManager');
  });

  it('accepts verbose as string "true" (MCP stdio string coercion)', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_dependencies');
    const result = await cb({ name: 'DiagramProcessor', depth: 1, verbose: 'true' });
    const parsed = JSON.parse(result.content[0].text);
    expect('members' in parsed[0]).toBe(true);
    expect('methodCount' in parsed[0]).toBe(false);
  });
});

describe('archguard_get_dependents', () => {
  it('returns dependents as summary by default', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_dependents');
    const result = await cb({ name: 'CacheManager', depth: 1 });
    const parsed = JSON.parse(result.content[0].text);
    const names = parsed.map((e: { name: string }) => e.name);
    expect(names).toContain('DiagramProcessor');
    // summary: no members array
    expect('members' in parsed[0]).toBe(false);
    expect('methodCount' in parsed[0]).toBe(true);
  });

  it('returns full entities when verbose=true', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_dependents');
    const result = await cb({ name: 'CacheManager', depth: 1, verbose: true });
    const parsed = JSON.parse(result.content[0].text);
    expect('members' in parsed[0]).toBe(true);
    expect('methodCount' in parsed[0]).toBe(false);
  });

  it('accepts depth as string (MCP protocol coercion)', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_dependents');
    const result = await cb({ name: 'CacheManager', depth: '1' });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.map((e: { name: string }) => e.name)).toContain('DiagramProcessor');
  });

  it('accepts verbose as string "true" (MCP stdio string coercion)', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_dependents');
    const result = await cb({ name: 'CacheManager', depth: 1, verbose: 'true' });
    const parsed = JSON.parse(result.content[0].text);
    expect('members' in parsed[0]).toBe(true);
    expect('methodCount' in parsed[0]).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// relationTypes filter (gap-query-relation-type-filter)
// ---------------------------------------------------------------------------

describe('archguard_get_dependencies / get_dependents — relationTypes', () => {
  function getToolSchema(
    server: McpServer,
    toolName: string
  ): z.ZodObject<z.ZodRawShape> | undefined {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const registeredTools = (server as any)._registeredTools as Record<
      string,
      { inputSchema?: z.ZodObject<z.ZodRawShape> }
    >;
    return registeredTools[toolName]?.inputSchema;
  }

  it('schema accepts the full relation-type enum on both tools', () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    registerTools(server, '/workspace');

    for (const toolName of ['archguard_get_dependencies', 'archguard_get_dependents']) {
      const schema = getToolSchema(server, toolName);
      expect(schema, `${toolName} is not registered`).toBeDefined();
      if (!schema) continue;
      expect(() =>
        schema.parse({
          name: 'Foo',
          relationTypes: [
            'inheritance',
            'implementation',
            'composition',
            'aggregation',
            'dependency',
            'association',
            'call',
          ],
        })
      ).not.toThrow();
    }
  });

  it('schema rejects unknown relation types on both tools', () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    registerTools(server, '/workspace');

    for (const toolName of ['archguard_get_dependencies', 'archguard_get_dependents']) {
      const schema = getToolSchema(server, toolName);
      expect(schema, `${toolName} is not registered`).toBeDefined();
      if (!schema) continue;
      expect(() => schema.parse({ name: 'Foo', relationTypes: ['bogus'] })).toThrow();
    }
  });

  it('omitted relationTypes keeps every relation type (backward compatibility)', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const defaultDeps = JSON.parse(
      (await tools.get('archguard_get_dependencies')({ name: 'DiagramProcessor', depth: 1 }))
        .content[0].text
    );
    expect(defaultDeps.map((e: { name: string }) => e.name)).toEqual([
      'CacheManager',
      'ILanguagePlugin',
    ]);

    const defaultDependents = JSON.parse(
      (await tools.get('archguard_get_dependents')({ name: 'ILanguagePlugin', depth: 1 }))
        .content[0].text
    );
    expect(defaultDependents.map((e: { name: string }) => e.name)).toEqual([
      'DiagramProcessor',
      'TypeScriptPlugin',
    ]);
  });

  it('get_dependents filters the BFS to the selected relation types', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const implementationOnly = JSON.parse(
      (
        await tools.get('archguard_get_dependents')({
          name: 'ILanguagePlugin',
          depth: 1,
          relationTypes: ['implementation'],
        })
      ).content[0].text
    );
    expect(implementationOnly.map((e: { name: string }) => e.name)).toEqual(['TypeScriptPlugin']);

    const dependencyOnly = JSON.parse(
      (
        await tools.get('archguard_get_dependents')({
          name: 'ILanguagePlugin',
          depth: 1,
          relationTypes: ['dependency'],
        })
      ).content[0].text
    );
    expect(dependencyOnly.map((e: { name: string }) => e.name)).toEqual(['DiagramProcessor']);
  });

  it('get_dependencies filters the BFS to the selected relation types', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    // DiagramProcessor has only dependency edges out; none are implementations.
    const implementationOnly = JSON.parse(
      (
        await tools.get('archguard_get_dependencies')({
          name: 'DiagramProcessor',
          depth: 1,
          relationTypes: ['implementation'],
        })
      ).content[0].text
    );
    expect(implementationOnly).toEqual([]);
  });

  it('edge-list relations honour relationTypes', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const result = await tools.get('archguard_get_dependents')({
      name: 'ILanguagePlugin',
      depth: 1,
      queryFormat: 'edge-list',
      relationTypes: ['implementation'],
    });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.entities.map((e: { name: string }) => e.name)).toEqual(['TypeScriptPlugin']);
    expect(parsed.relations.map((r: { type: string }) => r.type)).toEqual(['implementation']);
  });

  it('tool descriptions no longer deny call edges and document relationTypes', () => {
    const descriptions = new Map<string, string>();
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const originalTool = server.tool.bind(server);
    vi.spyOn(server, 'tool').mockImplementation((...args: unknown[]) => {
      descriptions.set(args[0] as string, args[1] as string);
      return (originalTool as Function)(...args);
    });
    registerTools(server, '/workspace');

    for (const toolName of ['archguard_get_dependencies', 'archguard_get_dependents']) {
      const description = descriptions.get(toolName);
      expect(description, `${toolName} is not registered`).toBeTruthy();
      expect(description).not.toContain('call graph edges');
      expect(description).not.toContain('are not included');
      expect(description).toContain('relationTypes');
      expect(description).toContain('call edges');
    }
  });
});

describe('archguard_find_implementers', () => {
  it('returns implementers as summary by default', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_find_implementers');
    const result = await cb({ name: 'ILanguagePlugin' });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].name).toBe('TypeScriptPlugin');
    expect('members' in parsed[0]).toBe(false);
    expect('methodCount' in parsed[0]).toBe(true);
  });

  it('returns full entities when verbose=true', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_find_implementers');
    const result = await cb({ name: 'ILanguagePlugin', verbose: true });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed[0].name).toBe('TypeScriptPlugin');
    expect('members' in parsed[0]).toBe(true);
  });

  it('accepts verbose as string "true" (MCP stdio string coercion)', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_find_implementers');
    const result = await cb({ name: 'ILanguagePlugin', verbose: 'true' });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed[0].name).toBe('TypeScriptPlugin');
    expect('members' in parsed[0]).toBe(true);
    expect('methodCount' in parsed[0]).toBe(false);
  });
});

describe('archguard_find_subclasses', () => {
  it('returns empty when no subclasses', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_find_subclasses');
    const result = await cb({ name: 'CacheManager' });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toHaveLength(0);
  });

  it('returns summary by default when subclasses exist', async () => {
    const subEntities: Entity[] = [
      makeEntity('base', 'BaseProcessor', 'class', 'src/base.ts'),
      makeEntity('sub', 'SubProcessor', 'class', 'src/sub.ts'),
    ];
    const subArchJson: ArchJSON = {
      version: '1.1',
      language: 'typescript',
      timestamp: '2026-01-01T00:00:00Z',
      sourceFiles: [],
      entities: subEntities,
      relations: [{ id: 'r1', source: 'sub', target: 'base', type: 'inheritance' }],
    };
    const { buildArchIndex } = await import('@/cli/query/arch-index-builder.js');
    const archIndex = buildArchIndex(subArchJson, 'h');
    const subEngine = new QueryEngine({ archJson: subArchJson, archIndex, scopeEntry });
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    loadEngineMock.mockResolvedValueOnce(wrapEngine({ engine: subEngine, archJson: subArchJson }));
    const tools = collectTools(server);

    const cb = tools.get('archguard_find_subclasses');
    const result = await cb({ name: 'BaseProcessor' });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].name).toBe('SubProcessor');
    expect('members' in parsed[0]).toBe(false);
    expect('methodCount' in parsed[0]).toBe(true);
  });
});

describe('archguard_get_file_entities', () => {
  it('finds entities in file', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_file_entities');
    const result = await cb({ filePath: 'src/cache.ts' });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].name).toBe('CacheManager');
    expect(parsed[0].members).toBeUndefined();
  });

  it('returns full file entities when verbose=true', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_file_entities');
    const result = await cb({ filePath: 'src/cache.ts', verbose: true });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed[0].name).toBe('CacheManager');
    expect(parsed[0].members).toBeDefined();
  });
});

describe('archguard_detect_cycles', () => {
  it('detects cycles', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_detect_cycles');
    const result = await cb({});
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.length).toBeGreaterThan(0);
    const memberNames = parsed[0].memberNames;
    expect(memberNames).toContain('CacheManager');
    expect(memberNames).toContain('DiagramProcessor');
  });

  it('default outputScope still returns a bare array (backward compatible)', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_detect_cycles');
    const result = await cb({ outputScope: 'class' });
    const parsed = JSON.parse(result.content[0].text);
    expect(Array.isArray(parsed)).toBe(true);
  });
});

describe('archguard_detect_cycles — outputScope=package', () => {
  it('reports directory-level mutual imports as evaluated with non-empty cycles', async () => {
    // a → a/b and a/b → a: a directory-level 2-cycle.
    const moduleGraph = makeTsModuleGraph(
      ['src/a', 'src/a/b'],
      [
        { from: 'src/a', to: 'src/a/b' },
        { from: 'src/a/b', to: 'src/a' },
      ]
    );
    loadEngineMock.mockResolvedValue(wrapArchJson(makeArchJsonWithModuleGraph(moduleGraph)));

    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const cb = collectTools(server).get('archguard_detect_cycles');
    const result = await cb({ outputScope: 'package' });
    const parsed = JSON.parse(result.content[0].text);

    expect(parsed.granularity).toBe('package');
    expect(parsed.evaluated).toBe(true);
    expect(parsed.cycles.length).toBeGreaterThan(0);
    const modules = parsed.cycles.flatMap((c: { modules: string[] }) => c.modules);
    expect(modules).toContain('src/a');
    expect(modules).toContain('src/a/b');
  });

  it('negative control: dropping the mutual edge yields evaluated=true with cycles []', async () => {
    // Only a → a/b remains: no cycle at the directory granularity.
    const moduleGraph = makeTsModuleGraph(['src/a', 'src/a/b'], [{ from: 'src/a', to: 'src/a/b' }]);
    loadEngineMock.mockResolvedValue(wrapArchJson(makeArchJsonWithModuleGraph(moduleGraph)));

    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const cb = collectTools(server).get('archguard_detect_cycles');
    const result = await cb({ outputScope: 'package' });
    const parsed = JSON.parse(result.content[0].text);

    expect(parsed.evaluated).toBe(true);
    expect(parsed.cycles).toEqual([]);
  });

  it('no directory-level edges (no moduleGraph) yields evaluated=false with a non-empty reason', async () => {
    // e.g. a Go scope — no tsAnalysis.moduleGraph at all.
    loadEngineMock.mockResolvedValue(wrapArchJson(makeArchJsonWithModuleGraph(undefined, 'go')));

    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const cb = collectTools(server).get('archguard_detect_cycles');
    const result = await cb({ outputScope: 'package' });
    const parsed = JSON.parse(result.content[0].text);

    // "not evaluated" must be a distinct value from "evaluated, no cycles".
    expect(parsed.granularity).toBe('package');
    expect(parsed.evaluated).toBe(false);
    expect(typeof parsed.reason).toBe('string');
    expect(parsed.reason.length).toBeGreaterThan(0);
    expect(parsed.cycles).toEqual([]);
  });
});

describe('archguard_summary', () => {
  it('returns scope summary', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_summary');
    const result = await cb({});
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.entityCount).toBe(5);
    expect(parsed.relationCount).toBe(4);
    expect(parsed.language).toBe('typescript');
    expect(parsed.kind).toBe('parsed');
  });
});

describe('scopeInfo in query responses', () => {
  const twoScopes = [
    { key: 'test123', label: 'src (typescript)', entityCount: 810 },
    { key: 'other456', label: 'src/cli (typescript)', entityCount: 446 },
  ];

  function withScopes(available: typeof twoScopes) {
    return {
      ...wrapEngine(createTestEngine()),
      availableScopes: available,
    };
  }

  it('summary response includes scopeInfo (key, sources, generatedAt)', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const result = await tools.get('archguard_summary')({});
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.entityCount).toBe(5);
    expect(parsed.scopeInfo).toEqual({
      key: 'test123',
      label: 'src (typescript)',
      sources: ['/project/src'],
      generatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(parsed.scopeInfo.warning).toBeUndefined();
  });

  it('find_entity keeps content[0] unchanged and adds scopeInfo as a second block', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const result = await tools.get('archguard_find_entity')({ name: 'CacheManager' });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].name).toBe('CacheManager');
    const second = JSON.parse(result.content[1].text);
    expect(second.scopeInfo.key).toBe('test123');
    expect(second.scopeInfo.sources).toEqual(['/project/src']);
    expect(second.scopeInfo.generatedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('warns with candidate scopes when 2 scopes exist and scope is omitted', async () => {
    loadEngineMock.mockResolvedValue(withScopes(twoScopes));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const summary = JSON.parse((await tools.get('archguard_summary')({})).content[0].text);
    expect(summary.scopeInfo.warning).toContain('test123');
    expect(summary.scopeInfo.warning).toContain('other456');
    expect(summary.scopeInfo.warning).toContain('810');
    expect(summary.scopeInfo.warning).toContain('446');

    const found = await tools.get('archguard_find_entity')({ name: 'CacheManager' });
    expect(JSON.parse(found.content[1].text).scopeInfo.warning).toContain('other456');
  });

  it('omits warning when scope is passed explicitly', async () => {
    loadEngineMock.mockResolvedValue(withScopes(twoScopes));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const summary = JSON.parse(
      (await tools.get('archguard_summary')({ scope: 'test123' })).content[0].text
    );
    expect(summary.scopeInfo.key).toBe('test123');
    expect(summary.scopeInfo.warning).toBeUndefined();
    expect(summary.scopeInfo.availableScopes).toBeUndefined();

    const found = await tools.get('archguard_find_entity')({
      name: 'CacheManager',
      scope: 'test123',
    });
    expect(JSON.parse(found.content[1].text).scopeInfo.warning).toBeUndefined();
  });

  it('does not warn when the manifest has a single scope', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const summary = JSON.parse((await tools.get('archguard_summary')({})).content[0].text);
    expect(summary.scopeInfo.warning).toBeUndefined();
  });
});

describe('snapshot staleness (generatedAt vs git HEAD)', () => {
  const head = { sha: 'abc123def456', committedAt: '2026-02-01T12:00:00+00:00' };
  const staleSnapshot = '2026-01-01T00:00:00.000Z';
  const freshSnapshot = '2026-03-01T00:00:00.000Z';

  function contextWithStaleness(staleness: StalenessInfo) {
    return wrapEngine(createTestEngine(), staleness);
  }

  it('computeStaleness flags a snapshot older than HEAD and explains how to refresh', () => {
    const staleness = computeStaleness(staleSnapshot, head);
    expect(staleness.status).toBe('stale');
    expect(staleness.generatedAt).toBe(staleSnapshot);
    expect(staleness.head).toEqual(head);
    expect(staleness.hint).toContain(head.sha);
    expect(staleness.hint).toContain('re-run archguard_analyze');
  });

  it('computeStaleness does not flag a snapshot newer than HEAD', () => {
    const staleness = computeStaleness(freshSnapshot, head);
    expect(staleness.status).toBe('fresh');
    expect(staleness.head).toEqual(head);
    expect(staleness.hint).toBeUndefined();
  });

  it('computeStaleness reports not-checked when git HEAD is unavailable', () => {
    const staleness = computeStaleness(staleSnapshot, undefined);
    expect(staleness.status).toBe('not-checked');
    expect(staleness.head).toBeUndefined();
    expect(staleness.hint).toContain('not checked');
  });

  it('summary response carries the stale marker and HEAD-vs-snapshot correspondence', async () => {
    loadEngineMock.mockResolvedValue(contextWithStaleness(computeStaleness(staleSnapshot, head)));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const summary = JSON.parse((await tools.get('archguard_summary')({})).content[0].text);
    expect(summary.scopeInfo.staleness.status).toBe('stale');
    expect(summary.scopeInfo.staleness.generatedAt).toBe(staleSnapshot);
    expect(summary.scopeInfo.staleness.head.sha).toBe(head.sha);
    expect(summary.scopeInfo.staleness.head.committedAt).toBe(head.committedAt);
    expect(summary.scopeInfo.staleness.hint).toContain('re-run archguard_analyze');
  });

  it('fresh snapshot is not marked and carries no re-run hint', async () => {
    loadEngineMock.mockResolvedValue(contextWithStaleness(computeStaleness(freshSnapshot, head)));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const summary = JSON.parse((await tools.get('archguard_summary')({})).content[0].text);
    expect(summary.scopeInfo.staleness.status).toBe('fresh');
    expect(summary.scopeInfo.staleness.hint).toBeUndefined();
  });

  it('array-payload tools expose staleness in their scopeInfo block', async () => {
    loadEngineMock.mockResolvedValue(contextWithStaleness(computeStaleness(staleSnapshot, head)));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const found = await tools.get('archguard_find_entity')({ name: 'CacheManager' });
    expect(JSON.parse(found.content[1].text).scopeInfo.staleness.status).toBe('stale');
  });

  it('not-checked is surfaced when git is unavailable', async () => {
    loadEngineMock.mockResolvedValue(
      contextWithStaleness(computeStaleness(staleSnapshot, undefined))
    );
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const summary = JSON.parse((await tools.get('archguard_summary')({})).content[0].text);
    expect(summary.scopeInfo.staleness.status).toBe('not-checked');
  });
});

// -- Go Atlas fixtures --

const goAtlasScopeEntry: QueryScopeEntry = {
  key: 'gotest456',
  label: 'src (go)',
  language: 'go',
  kind: 'parsed',
  sources: ['/project/src'],
  entityCount: 0,
  relationCount: 0,
  hasAtlasExtension: true,
};

function makeGoAtlasArchJson(): ArchJSON {
  const extensions: ArchJSONExtensions = {
    goAtlas: {
      version: '2.0',
      layers: {
        package: {
          nodes: [
            {
              id: 'github.com/org/repo/internal/query',
              name: 'internal/query',
              type: 'internal',
              fileCount: 3,
            },
            {
              id: 'github.com/org/repo/internal/store',
              name: 'internal/store',
              type: 'internal',
              fileCount: 2,
            },
          ],
          edges: [
            {
              source: 'github.com/org/repo/internal/query',
              target: 'github.com/org/repo/internal/store',
              strength: 3,
            },
          ],
          cycles: [],
        },
        capability: {
          nodes: [
            {
              id: 'internal/query.Querier',
              name: 'Querier',
              type: 'interface',
              package: 'internal/query',
              exported: true,
            },
            {
              id: 'internal/store.StoreImpl',
              name: 'StoreImpl',
              type: 'struct',
              package: 'internal/store',
              exported: true,
            },
          ],
          edges: [
            {
              id: 'e1',
              type: 'implements',
              source: 'internal/store.StoreImpl',
              target: 'internal/query.Querier',
              confidence: 1.0,
            },
          ],
        },
        goroutine: {
          nodes: [
            {
              id: 'spawn-1',
              name: 'handleConn',
              type: 'spawned',
              package: 'internal/query',
              location: { file: 'query.go', line: 42 },
            },
            {
              id: 'spawn-2',
              name: 'worker',
              type: 'spawned',
              package: 'internal/query',
              location: { file: 'query.go', line: 55 },
            },
          ],
          edges: [{ from: 'spawn-1', to: 'spawn-2', spawnType: 'go-stmt' }],
          channels: [],
          channelEdges: [],
        },
        // No flow layer intentionally
      },
      metadata: {
        generatedAt: '2026-01-01T00:00:00Z',
        generationStrategy: {
          functionBodyStrategy: 'none',
          detectedFrameworks: [],
          followIndirectCalls: false,
          goplsEnabled: false,
        },
        completeness: { package: 1.0, capability: 1.0, goroutine: 1.0, flow: 0 },
        performance: { fileCount: 5, parseTime: 100, totalTime: 200, memoryUsage: 1024 },
      },
    },
  };

  return {
    version: '1.1',
    language: 'go',
    timestamp: '2026-01-01T00:00:00Z',
    sourceFiles: [],
    entities: [],
    relations: [],
    extensions,
  };
}

function createGoAtlasEngine(): { engine: QueryEngine; archJson: ArchJSON } {
  const archJson = makeGoAtlasArchJson();
  const archIndex = buildArchIndex(archJson, 'goatlashash');
  const engine = new QueryEngine({ archJson, archIndex, scopeEntry: goAtlasScopeEntry });
  return { engine, archJson };
}

describe('archguard_get_atlas_layer', () => {
  it('format=full + layer=package returns the raw PackageGraph JSON', async () => {
    loadEngineMock.mockResolvedValueOnce(wrapEngine(createGoAtlasEngine()));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_atlas_layer');
    const result = await cb({ layer: 'package', format: 'full' });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.nodes).toBeDefined();
    expect(parsed.edges).toBeDefined();
    expect(Array.isArray(parsed.nodes)).toBe(true);
    expect(Array.isArray(parsed.edges)).toBe(true);
    expect(parsed.nodes).toHaveLength(2);
    expect(parsed.edges).toHaveLength(1);
  });

  it('format=adjacency + layer=package returns [{from, to, label}] with short names', async () => {
    loadEngineMock.mockResolvedValueOnce(wrapEngine(createGoAtlasEngine()));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_atlas_layer');
    const result = await cb({ layer: 'package', format: 'adjacency' });
    const parsed = JSON.parse(result.content[0].text);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].from).toBe('internal/query');
    expect(parsed[0].to).toBe('internal/store');
    expect(parsed[0].label).toBe('3 refs');
  });

  it('format=adjacency + layer=capability returns [{from, to, label}] with node names', async () => {
    loadEngineMock.mockResolvedValueOnce(wrapEngine(createGoAtlasEngine()));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_atlas_layer');
    const result = await cb({ layer: 'capability', format: 'adjacency' });
    const parsed = JSON.parse(result.content[0].text);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].from).toBe('StoreImpl');
    expect(parsed[0].to).toBe('Querier');
    expect(parsed[0].label).toBe('implements');
  });

  it('format=adjacency + layer=goroutine returns [{from, to}] without label', async () => {
    loadEngineMock.mockResolvedValueOnce(wrapEngine(createGoAtlasEngine()));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_atlas_layer');
    const result = await cb({ layer: 'goroutine', format: 'adjacency' });
    const parsed = JSON.parse(result.content[0].text);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].from).toBe('handleConn');
    expect(parsed[0].to).toBe('worker');
    expect(parsed[0].label).toBeUndefined();
  });

  it('format=adjacency + layer=flow returns error message', async () => {
    loadEngineMock.mockResolvedValueOnce(wrapEngine(createGoAtlasEngine()));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_atlas_layer');
    const result = await cb({ layer: 'flow', format: 'adjacency' });
    const text = result.content[0].text;
    expect(text).toMatch(/does not support adjacency|use format="full"/i);
  });

  it('no Atlas extension returns error message containing "No Atlas data"', async () => {
    // Use default TypeScript engine (no Atlas extension)
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_atlas_layer');
    const result = await cb({ layer: 'package', format: 'full' });
    const text = result.content[0].text;
    expect(text).toMatch(/No Atlas data/i);
  });

  it('layer absent in Atlas fixture returns message containing "empty"', async () => {
    // The fixture has no flow layer
    loadEngineMock.mockResolvedValueOnce(wrapEngine(createGoAtlasEngine()));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_atlas_layer');
    const result = await cb({ layer: 'flow', format: 'full' });
    const text = result.content[0].text;
    expect(text).toMatch(/empty/i);
  });

  it('default format is full — omitting format gives same result as format=full', async () => {
    loadEngineMock
      .mockResolvedValueOnce(wrapEngine(createGoAtlasEngine()))
      .mockResolvedValueOnce(wrapEngine(createGoAtlasEngine()));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_atlas_layer');
    const withFull = await cb({ layer: 'package', format: 'full' });
    const withoutFormat = await cb({ layer: 'package' });
    expect(withoutFormat.content[0].text).toBe(withFull.content[0].text);
  });
});

describe('archguard_get_package_stats', () => {
  function makePackageStatsEngine(
    result: import('@/cli/query/query-engine.js').PackageStatsResult
  ) {
    const { engine, archJson } = createTestEngine();
    vi.spyOn(engine, 'getPackageStats').mockReturnValue(result);
    return { engine, archJson };
  }

  const goAtlasResult: import('@/cli/query/query-engine.js').PackageStatsResult = {
    meta: { dataPath: 'go-atlas', locAvailable: false },
    packages: [
      { package: 'internal/query', fileCount: 5, entityCount: 10, methodCount: 15, fieldCount: 3 },
      { package: 'internal/store', fileCount: 3, entityCount: 6, methodCount: 8, fieldCount: 2 },
      { package: 'cmd', fileCount: 1, entityCount: 2, methodCount: 3, fieldCount: 0 },
    ],
  };

  const ooResult: import('@/cli/query/query-engine.js').PackageStatsResult = {
    meta: { dataPath: 'oo-derived', locAvailable: true, locBasis: 'maxEndLine' },
    packages: [
      {
        package: 'com/example/service',
        fileCount: 5,
        entityCount: 8,
        methodCount: 12,
        fieldCount: 4,
        loc: 800,
      },
      {
        package: 'com/example/model',
        fileCount: 2,
        entityCount: 3,
        methodCount: 0,
        fieldCount: 6,
        loc: 200,
      },
    ],
  };

  it('default call returns JSON with meta.dataPath and packages array', async () => {
    loadEngineMock.mockResolvedValueOnce(wrapEngine(makePackageStatsEngine(goAtlasResult)));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_package_stats');
    const result = await cb({ depth: 2, sortBy: 'loc' });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.meta.dataPath).toBe('go-atlas');
    expect(Array.isArray(parsed.packages)).toBe(true);
    expect(parsed.packages.length).toBeGreaterThan(0);
  });

  it('sortBy=fileCount returns packages sorted by fileCount DESC', async () => {
    loadEngineMock.mockResolvedValueOnce(wrapEngine(makePackageStatsEngine(goAtlasResult)));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_package_stats');
    const result = await cb({ depth: 2, sortBy: 'fileCount' });
    const parsed = JSON.parse(result.content[0].text);
    const fileCounts = parsed.packages.map((p: { fileCount: number }) => p.fileCount);
    for (let i = 1; i < fileCounts.length; i++) {
      expect(fileCounts[i]).toBeLessThanOrEqual(fileCounts[i - 1]);
    }
  });

  it('sortBy=entityCount returns packages sorted by entityCount DESC', async () => {
    loadEngineMock.mockResolvedValueOnce(wrapEngine(makePackageStatsEngine(goAtlasResult)));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_package_stats');
    const result = await cb({ depth: 2, sortBy: 'entityCount' });
    const parsed = JSON.parse(result.content[0].text);
    const counts = parsed.packages.map((p: { entityCount: number }) => p.entityCount);
    for (let i = 1; i < counts.length; i++) {
      expect(counts[i]).toBeLessThanOrEqual(counts[i - 1]);
    }
  });

  it('topN=2 limits output to 2 packages', async () => {
    loadEngineMock.mockResolvedValueOnce(wrapEngine(makePackageStatsEngine(goAtlasResult)));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_package_stats');
    const result = await cb({ depth: 2, sortBy: 'loc', topN: 2 });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.packages.length).toBeLessThanOrEqual(2);
  });

  it('minFileCount=3 filters out packages with fewer than 3 files', async () => {
    loadEngineMock.mockResolvedValueOnce(wrapEngine(makePackageStatsEngine(goAtlasResult)));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_package_stats');
    const result = await cb({ depth: 2, sortBy: 'loc', minFileCount: 3 });
    const parsed = JSON.parse(result.content[0].text);
    for (const pkg of parsed.packages) {
      expect(pkg.fileCount).toBeGreaterThanOrEqual(3);
    }
  });

  it('minLoc=500 with locAvailable=true filters packages below threshold', async () => {
    loadEngineMock.mockResolvedValueOnce(wrapEngine(makePackageStatsEngine(ooResult)));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_package_stats');
    const result = await cb({ depth: 3, sortBy: 'loc', minLoc: 500 });
    const parsed = JSON.parse(result.content[0].text);
    // Only com/example/service (loc=800) should pass; com/example/model (loc=200) is filtered
    expect(parsed.packages.length).toBe(1);
    expect(parsed.packages[0].package).toBe('com/example/service');
  });

  it('minLoc=500 with locAvailable=false (Go) does not filter any entry', async () => {
    loadEngineMock.mockResolvedValueOnce(wrapEngine(makePackageStatsEngine(goAtlasResult)));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_package_stats');
    const result = await cb({ depth: 2, sortBy: 'loc', minLoc: 500 });
    const parsed = JSON.parse(result.content[0].text);
    // goAtlasResult has locAvailable=false, so minLoc is ignored
    expect(parsed.packages.length).toBe(goAtlasResult.packages.length);
  });

  it('empty packages returns "No package statistics available for this scope."', async () => {
    const emptyResult: import('@/cli/query/query-engine.js').PackageStatsResult = {
      meta: { dataPath: 'go-atlas', locAvailable: false },
      packages: [],
    };
    loadEngineMock.mockResolvedValueOnce(wrapEngine(makePackageStatsEngine(emptyResult)));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const cb = tools.get('archguard_get_package_stats');
    const result = await cb({ depth: 2, sortBy: 'loc' });
    expect(result.content[0].text).toBe('No package statistics available for this scope.');
  });

  it('no query data returns standard "No query data found" error', async () => {
    loadEngineMock.mockRejectedValueOnce(
      new Error('No query data found. Run `archguard analyze` first.')
    );
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server, '/workspace/default');

    const cb = tools.get('archguard_get_package_stats');
    const result = await cb({ projectRoot: '/tmp/project', depth: 2, sortBy: 'loc' });
    expect(result.content[0].text).toContain('No query data found');
  });
});

describe('Phase 86 MCP schema outputScope/queryFormat', () => {
  function getToolSchema(
    server: McpServer,
    toolName: string
  ): z.ZodObject<z.ZodRawShape> | undefined {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const registeredTools = (server as any)._registeredTools as Record<
      string,
      { inputSchema?: z.ZodObject<z.ZodRawShape> }
    >;
    return registeredTools[toolName]?.inputSchema;
  }

  it('archguard_get_dependencies: outputScope param defaults to "method"', () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    registerTools(server, '/workspace');
    const schema = getToolSchema(server, 'archguard_get_dependencies');
    expect(schema).toBeDefined();
    const result = schema.parse({ name: 'Foo', depth: 1 });
    expect(result.outputScope).toBe('method');
  });

  it('archguard_summary: outputScope param defaults to "package"', () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    registerTools(server, '/workspace');
    const schema = getToolSchema(server, 'archguard_summary');
    expect(schema).toBeDefined();
    const result = schema.parse({});
    expect(result.outputScope).toBe('package');
  });

  it('archguard_find_entity: outputScope enum contains package, class, method', () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    registerTools(server, '/workspace');
    const schema = getToolSchema(server, 'archguard_find_entity');
    expect(schema).toBeDefined();
    // Valid values should parse
    expect(() => schema.parse({ outputScope: 'package' })).not.toThrow();
    expect(() => schema.parse({ outputScope: 'class' })).not.toThrow();
    expect(() => schema.parse({ outputScope: 'method' })).not.toThrow();
    // Default is class for find_entity
    const result = schema.parse({});
    expect(result.outputScope).toBe('class');
  });

  it('queryFormat param: value "invalid" fails zod parse', () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    registerTools(server, '/workspace');
    const schema = getToolSchema(server, 'archguard_get_dependencies');
    expect(schema).toBeDefined();
    expect(() => schema.parse({ name: 'Foo', depth: 1, queryFormat: 'invalid' })).toThrow();
  });

  it('queryFormat param: value "edge-list" passes zod parse', () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    registerTools(server, '/workspace');
    const schema = getToolSchema(server, 'archguard_get_dependencies');
    expect(schema).toBeDefined();
    const result = schema.parse({ name: 'Foo', depth: 1, queryFormat: 'edge-list' });
    expect(result.queryFormat).toBe('edge-list');
  });
});

// ── Bug fix: entities.map is not a function when queryFormat='edge-list' ──────
// When queryFormat='edge-list' and verbose=false, applyView() was calling
// entities.map() on an EdgeListOutput object (not an array), crashing with
// "entities.map is not a function".
describe('edge-list queryFormat — applyView crash fix', () => {
  it('get_dependencies + edge-list returns { entities, relations } not array', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);
    const cb = tools.get('archguard_get_dependencies');
    const result = await cb({ name: 'DiagramProcessor', depth: 1, queryFormat: 'edge-list' });
    const parsed = JSON.parse(result.content[0].text);
    expect(Array.isArray(parsed)).toBe(false);
    expect(Array.isArray(parsed.entities)).toBe(true);
    expect(Array.isArray(parsed.relations)).toBe(true);
    const names = parsed.entities.map((e: { name: string }) => e.name);
    expect(names).toContain('CacheManager');
    expect(names).toContain('ILanguagePlugin');
  });

  it('get_dependents + edge-list returns { entities, relations } not array', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);
    const cb = tools.get('archguard_get_dependents');
    const result = await cb({ name: 'CacheManager', depth: 1, queryFormat: 'edge-list' });
    const parsed = JSON.parse(result.content[0].text);
    expect(Array.isArray(parsed)).toBe(false);
    expect(Array.isArray(parsed.entities)).toBe(true);
    expect(Array.isArray(parsed.relations)).toBe(true);
    const names = parsed.entities.map((e: { name: string }) => e.name);
    expect(names).toContain('DiagramProcessor');
  });

  it('find_implementers + edge-list returns { entities, relations } not array', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);
    const cb = tools.get('archguard_find_implementers');
    const result = await cb({ name: 'ILanguagePlugin', queryFormat: 'edge-list' });
    const parsed = JSON.parse(result.content[0].text);
    expect(Array.isArray(parsed)).toBe(false);
    expect(Array.isArray(parsed.entities)).toBe(true);
    expect(Array.isArray(parsed.relations)).toBe(true);
    expect(parsed.entities[0].name).toBe('TypeScriptPlugin');
  });

  it('find_subclasses + edge-list returns { entities, relations } not array', async () => {
    const subEntities: Entity[] = [
      makeEntity('base2', 'BaseProcessor', 'class', 'src/base.ts'),
      makeEntity('sub2', 'SubProcessor', 'class', 'src/sub.ts'),
    ];
    const subArchJson: ArchJSON = {
      version: '1.1',
      language: 'typescript',
      timestamp: '2026-01-01T00:00:00Z',
      sourceFiles: [],
      entities: subEntities,
      relations: [{ id: 'r2', source: 'sub2', target: 'base2', type: 'inheritance' }],
    };
    const { buildArchIndex } = await import('@/cli/query/arch-index-builder.js');
    const archIndex = buildArchIndex(subArchJson, 'h2');
    const subEngine = new QueryEngine({ archJson: subArchJson, archIndex, scopeEntry });
    loadEngineMock.mockResolvedValueOnce(wrapEngine({ engine: subEngine, archJson: subArchJson }));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);
    const cb = tools.get('archguard_find_subclasses');
    const result = await cb({ name: 'BaseProcessor', queryFormat: 'edge-list' });
    const parsed = JSON.parse(result.content[0].text);
    expect(Array.isArray(parsed)).toBe(false);
    expect(Array.isArray(parsed.entities)).toBe(true);
    expect(parsed.entities[0].name).toBe('SubProcessor');
  });

  it('get_file_entities + edge-list returns { entities, relations } not array', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);
    const cb = tools.get('archguard_get_file_entities');
    const result = await cb({ filePath: 'src/cache.ts', queryFormat: 'edge-list' });
    const parsed = JSON.parse(result.content[0].text);
    expect(Array.isArray(parsed)).toBe(false);
    expect(Array.isArray(parsed.entities)).toBe(true);
    expect(Array.isArray(parsed.relations)).toBe(true);
    expect(parsed.entities[0].name).toBe('CacheManager');
  });

  it('find_entity (by name) + edge-list + verbose=false returns { entities, relations } not array', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);
    const cb = tools.get('archguard_find_entity');
    const result = await cb({ name: 'CacheManager', queryFormat: 'edge-list', verbose: false });
    const parsed = JSON.parse(result.content[0].text);
    expect(Array.isArray(parsed)).toBe(false);
    expect(Array.isArray(parsed.entities)).toBe(true);
    expect(Array.isArray(parsed.relations)).toBe(true);
    expect(parsed.entities[0].name).toBe('CacheManager');
  });

  it('find_entity (by entityType) + edge-list returns { entities, relations } not array', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);
    const cb = tools.get('archguard_find_entity');
    const result = await cb({ entityType: 'interface', queryFormat: 'edge-list', verbose: false });
    const parsed = JSON.parse(result.content[0].text);
    expect(Array.isArray(parsed)).toBe(false);
    expect(Array.isArray(parsed.entities)).toBe(true);
    expect(parsed.entities.some((e: { name: string }) => e.name === 'ILanguagePlugin')).toBe(true);
  });
});

// ── gap-query-edge-list-leaks-full-relations ────────────────────────────────
// get_dependencies edge-list must emit only the query closure's relations, and
// support topN / field filtering for high-degree entities.
describe('archguard_get_dependencies edge-list closure + bounding', () => {
  it('relations stay inside the queried entity closure (not the whole scope)', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);
    const cb = tools.get('archguard_get_dependencies');
    const result = await cb({
      name: 'DiagramProcessor',
      depth: 1,
      queryFormat: 'edge-list',
    });
    const parsed = JSON.parse(result.content[0].text);
    const pairs = parsed.relations.map((r: { from: string; to: string }) => `${r.from}->${r.to}`);
    // dp→cm, dp→ilp (from dp's own edges) and cm→dp (within the closure).
    expect(pairs).toContain('dp->cm');
    expect(pairs).toContain('dp->ilp');
    expect(pairs).toContain('cm->dp');
    // tsp→ilp is outside the {DiagramProcessor, neighbors} closure.
    expect(pairs).not.toContain('tsp->ilp');
    expect(parsed.relations).toHaveLength(3);
  });

  it('topN truncates relations and reports totalRelations/truncated', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);
    const cb = tools.get('archguard_get_dependencies');
    const result = await cb({
      name: 'DiagramProcessor',
      depth: 1,
      queryFormat: 'edge-list',
      topN: 2,
    });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.relations).toHaveLength(2);
    expect(parsed.totalRelations).toBe(3);
    expect(parsed.truncated).toBe(true);
  });

  it('relationFields restricts serialized relation fields', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);
    const cb = tools.get('archguard_get_dependencies');
    const result = await cb({
      name: 'DiagramProcessor',
      depth: 1,
      queryFormat: 'edge-list',
      relationFields: ['from', 'to'],
    });
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.relations.length).toBeGreaterThan(0);
    for (const relation of parsed.relations) {
      expect(Object.keys(relation).sort()).toEqual(['from', 'to']);
    }
  });
});

describe('createMcpCommand', () => {
  it('registers with correct name', async () => {
    const { createMcpCommand } = await import('@/cli/commands/mcp.js');
    const cmd = createMcpCommand();
    expect(cmd.name()).toBe('mcp');
    expect(cmd.description()).toContain('MCP');
  });

  it('does not expose --arch-dir and --scope options', async () => {
    const { createMcpCommand } = await import('@/cli/commands/mcp.js');
    const cmd = createMcpCommand();
    const optionNames = cmd.options.map((o) => o.long);
    expect(optionNames).not.toContain('--arch-dir');
    expect(optionNames).not.toContain('--scope');
  });
});

describe('MCP parse pool transport teardown', () => {
  it('coalesces input end then close into exactly one cleanup', async () => {
    const input = new PassThrough();
    const transport = new StdioServerTransport(input);
    const signals = new EventEmitter();
    const terminate = vi.fn().mockResolvedValue(undefined);
    const dispose = wireParsePoolTeardown(
      transport,
      { terminate } as never,
      input,
      process.exit,
      signals
    );
    input.emit('end');
    input.emit('close');
    await vi.waitFor(() => expect(terminate).toHaveBeenCalledTimes(1));
    dispose();
  });

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const)(
    'awaits cleanup before %s exit and disposer removes handlers',
    async (signal, code) => {
      const input = new PassThrough();
      const transport = new StdioServerTransport(input);
      const signals = new EventEmitter();
      let release!: () => void;
      const terminate = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
      const exit = vi.fn() as unknown as (code: number) => never;
      const dispose = wireParsePoolTeardown(
        transport,
        { terminate } as never,
        input,
        exit,
        signals
      );
      signals.emit(signal);
      expect(terminate).toHaveBeenCalledTimes(1);
      expect(exit).not.toHaveBeenCalled();
      release();
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(code));
      dispose();
      expect(signals.listenerCount('SIGINT')).toBe(0);
      expect(signals.listenerCount('SIGTERM')).toBe(0);
      signals.emit(signal);
      expect(terminate).toHaveBeenCalledTimes(1);
      expect(exit).toHaveBeenCalledTimes(1);
    }
  );
});

// ── Phase 120: Atlas analytics tool registration via createMcpServer ──────────

// -- Go-Atlas-only capability declaration (gap-ts-package-graph-capability-undeclared) --

describe('archguard_summary — packageGraph capability declaration', () => {
  it('TypeScript scope: packageGraph=false carries a non-empty kind/reason (not silently false)', async () => {
    // default mock is a TypeScript scope with no goAtlas extension
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const cb = collectTools(server).get('archguard_summary');
    const parsed = JSON.parse((await cb({})).content[0].text) as {
      capabilities: {
        packageGraph: boolean;
        packageGraphKind: string;
        packageGraphReason: string;
      };
    };

    expect(parsed.capabilities.packageGraph).toBe(false);
    expect(parsed.capabilities.packageGraphKind).toBe('none');
    expect(typeof parsed.capabilities.packageGraphReason).toBe('string');
    expect(parsed.capabilities.packageGraphReason.length).toBeGreaterThan(0);
    // The reason names a tool that DOES work on TS, so callers do not have to probe.
    expect(parsed.capabilities.packageGraphReason).toContain('archguard_get_package_stats');
  });

  it('Go Atlas scope: packageGraph=true with packageGraphKind=go-atlas (unchanged availability)', async () => {
    loadEngineMock.mockResolvedValueOnce(wrapEngine(createGoAtlasEngine()));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const cb = collectTools(server).get('archguard_summary');
    const parsed = JSON.parse((await cb({})).content[0].text) as {
      capabilities: {
        packageGraph: boolean;
        packageGraphKind: string;
        packageGraphReason: string;
      };
    };

    expect(parsed.capabilities.packageGraph).toBe(true);
    expect(parsed.capabilities.packageGraphKind).toBe('go-atlas');
    expect(parsed.capabilities.packageGraphReason.length).toBeGreaterThan(0);
  });
});

/** Collect the atlas analytics tools (fan-in/fan-out/god-packages) as name → handler. */
async function collectAtlasTools(): Promise<Map<string, Function>> {
  const { registerAtlasAnalyticsTools } = await import('@/cli/mcp/tools/atlas-analytics-tools.js');
  const server = new McpServer({ name: 'test', version: '1.0.0' });
  const tools = new Map<string, Function>();
  const originalTool = server.tool.bind(server);
  vi.spyOn(server, 'tool').mockImplementation((...args: unknown[]) => {
    tools.set(args[0] as string, args[args.length - 1] as Function);
    return (originalTool as Function)(...args);
  });
  registerAtlasAnalyticsTools(server, '/workspace');
  return tools;
}

describe('archguard_get_package_fanin — Go-Atlas-only boundary', () => {
  it('TypeScript scope: applicable=false with an alternative naming archguard_get_package_stats', async () => {
    // default mock is a TypeScript scope with hasAtlasExtension: false
    const tools = await collectAtlasTools();
    const cb = tools.get('archguard_get_package_fanin');
    const parsed = JSON.parse((await cb({})).content[0].text) as {
      applicable: boolean;
      reason: string;
      alternative: string;
    };

    expect(parsed.applicable).toBe(false);
    expect(typeof parsed.alternative).toBe('string');
    expect(parsed.alternative.length).toBeGreaterThan(0);
    expect(parsed.alternative).toContain('archguard_get_package_stats');
  });
});

describe('Go-Atlas-only tool descriptions', () => {
  it('fan-in / fan-out / atlas-layer first sentences all name "Go Atlas"', async () => {
    const { registerAtlasAnalyticsTools } =
      await import('@/cli/mcp/tools/atlas-analytics-tools.js');
    const descriptions = new Map<string, string>();

    const capture = (register: (server: McpServer, root: string) => void): void => {
      const server = new McpServer({ name: 'test', version: '1.0.0' });
      const originalTool = server.tool.bind(server);
      vi.spyOn(server, 'tool').mockImplementation((...args: unknown[]) => {
        descriptions.set(args[0] as string, args[1] as string);
        return (originalTool as Function)(...args);
      });
      register(server, '/workspace');
    };

    capture(registerTools);
    capture(registerAtlasAnalyticsTools);

    for (const name of [
      'archguard_get_package_fanin',
      'archguard_get_package_fanout',
      'archguard_get_atlas_layer',
    ]) {
      const description = descriptions.get(name);
      expect(description, `${name} is not registered`).toBeTruthy();
      // first sentence = up to the first period/newline
      const firstSentence = (description ?? '').split(/[.\n]/)[0] ?? '';
      expect(firstSentence).toContain('Go Atlas');
    }
  });
});

describe('createMcpServer — atlas analytics tool registration', () => {
  it('registers archguard_get_package_fanin', async () => {
    const { registerAtlasAnalyticsTools } =
      await import('@/cli/mcp/tools/atlas-analytics-tools.js');
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = new Map<string, Function>();
    const originalTool = server.tool.bind(server);
    vi.spyOn(server, 'tool').mockImplementation((...args: unknown[]) => {
      const name = args[0] as string;
      const cb = args[args.length - 1] as Function;
      tools.set(name, cb);
      return (originalTool as Function)(...args);
    });
    registerAtlasAnalyticsTools(server, '/workspace');
    expect(tools.has('archguard_get_package_fanin')).toBe(true);
  });

  it('registers archguard_get_package_fanout', async () => {
    const { registerAtlasAnalyticsTools } =
      await import('@/cli/mcp/tools/atlas-analytics-tools.js');
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = new Map<string, Function>();
    const originalTool = server.tool.bind(server);
    vi.spyOn(server, 'tool').mockImplementation((...args: unknown[]) => {
      const name = args[0] as string;
      const cb = args[args.length - 1] as Function;
      tools.set(name, cb);
      return (originalTool as Function)(...args);
    });
    registerAtlasAnalyticsTools(server, '/workspace');
    expect(tools.has('archguard_get_package_fanout')).toBe(true);
  });

  it('registers archguard_detect_god_packages', async () => {
    const { registerAtlasAnalyticsTools } =
      await import('@/cli/mcp/tools/atlas-analytics-tools.js');
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = new Map<string, Function>();
    const originalTool = server.tool.bind(server);
    vi.spyOn(server, 'tool').mockImplementation((...args: unknown[]) => {
      const name = args[0] as string;
      const cb = args[args.length - 1] as Function;
      tools.set(name, cb);
      return (originalTool as Function)(...args);
    });
    registerAtlasAnalyticsTools(server, '/workspace');
    expect(tools.has('archguard_detect_god_packages')).toBe(true);
  });
});

describe('stale default scope refusal (MCP surface)', () => {
  const staleScopes: QueryScopeEntry[] = [
    {
      key: 'root-stale',
      label: 'repo (typescript)',
      language: 'typescript',
      kind: 'parsed',
      sources: ['/project'],
      entityCount: 6151,
      relationCount: 0,
      hasAtlasExtension: false,
      generatedAt: '2026-11-04T08:26:15.486Z',
    },
    {
      key: 'child-fresh',
      label: 'src (typescript)',
      language: 'typescript',
      kind: 'parsed',
      sources: ['/project/packages/quay/src'],
      entityCount: 1177,
      relationCount: 0,
      hasAtlasExtension: false,
      generatedAt: '2026-12-05T15:53:23.895Z',
    },
  ];

  it('refuses an implicit stale default and names both scopes in the message', async () => {
    const freshness = computeScopeFreshness(
      { version: '1.1', generatedAt: '2026-12-05T15:53:32.639Z', scopes: staleScopes },
      staleScopes[0],
      false,
      '/project'
    );
    loadEngineMock.mockRejectedValueOnce(new StaleDefaultScopeError(freshness, staleScopes));
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const result = await tools.get('archguard_summary')({});
    const text = result.content[0].text as string;

    // The reading is not answered from the older snapshot; the refusal is actionable.
    expect(text).toContain('Refusing the default scope');
    expect(text).toContain('root-stale');
    expect(text).toContain('child-fresh');
    expect(text).toContain('Pass an explicit scope');
  });

  it('still answers when the caller names the snapshot explicitly', async () => {
    const server = new McpServer({ name: 'test', version: '1.0.0' });
    const tools = collectTools(server);

    const result = await tools.get('archguard_summary')({ scope: 'root-stale' });
    const parsed = JSON.parse(result.content[0].text);

    expect(parsed.entityCount).toBe(5);
    expect(loadEngineMock).toHaveBeenCalledWith('/workspace/.archguard', 'root-stale');
  });
});
