import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import path from 'path';
import crypto from 'crypto';
import os from 'os';
import { fileURLToPath } from 'node:url';
import { resolveScope, loadEngine, readManifest } from '@/cli/query/engine-loader.js';
import { computeScopeFreshness, StaleDefaultScopeError } from '@/cli/query/scope-freshness.js';
import { buildArchIndex } from '@/cli/query/arch-index-builder.js';
import type { QueryManifest, QueryScopeEntry } from '@/cli/query/query-manifest.js';
import type { ArchJSON } from '@/types/index.js';
import {
  QUERY_SCOPE_RESOLUTION_CONTRACT_FIELDS,
  computeStaleness,
  resolveScope as resolveScopeFromEntry,
  type ResolvedScopeInfo,
  type ScopeResolutionContract,
  type StalenessInfo,
  type StalenessStatus,
} from '@/index.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeArchJson(overrides: Partial<ArchJSON> = {}): ArchJSON {
  return {
    version: '1.1',
    language: 'typescript',
    timestamp: new Date().toISOString(),
    sourceFiles: [],
    entities: [
      {
        id: 'A',
        name: 'Alpha',
        type: 'class',
        visibility: 'public',
        members: [],
        sourceLocation: { file: 'src/alpha.ts', startLine: 1, endLine: 10 },
      },
    ],
    relations: [],
    ...overrides,
  };
}

const scope1: QueryScopeEntry = {
  key: 'scope-1',
  label: 'src',
  kind: 'parsed',
  sources: ['./src'],
  language: 'typescript',
  entityCount: 100,
  relationCount: 50,
  hasAtlasExtension: false,
};

const scope2: QueryScopeEntry = {
  key: 'scope-2',
  label: 'lib',
  kind: 'derived',
  sources: ['./lib'],
  language: 'typescript',
  entityCount: 30,
  relationCount: 10,
  hasAtlasExtension: false,
};

function makeManifest(scopes: QueryScopeEntry[]): QueryManifest {
  return {
    version: '1.1',
    generatedAt: new Date().toISOString(),
    globalScopeKey: scopes[0]?.key,
    scopes,
  };
}

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'archguard-loader-test-'));
});

afterEach(async () => {
  await fs.remove(tmpDir);
});

async function writeManifest(scopes: QueryScopeEntry[]): Promise<void> {
  const manifestDir = path.join(tmpDir, 'query');
  await fs.ensureDir(manifestDir);
  await fs.writeJson(path.join(manifestDir, 'manifest.json'), makeManifest(scopes));
}

async function writeScopeArchJson(
  scopeKey: string,
  archJson: ArchJSON
): Promise<{ archJsonHash: string }> {
  const scopeDir = path.join(tmpDir, 'query', scopeKey);
  await fs.ensureDir(scopeDir);
  const content = JSON.stringify(archJson);
  await fs.writeFile(path.join(scopeDir, 'arch.json'), content, 'utf-8');
  const hash = crypto.createHash('sha256').update(content).digest('hex');
  return { archJsonHash: hash };
}

async function writeScopeArchIndex(
  scopeKey: string,
  archJson: ArchJSON,
  archJsonHash: string
): Promise<void> {
  const scopeDir = path.join(tmpDir, 'query', scopeKey);
  await fs.ensureDir(scopeDir);
  const index = buildArchIndex(archJson, archJsonHash);
  await fs.writeJson(path.join(scopeDir, 'arch-index.json'), index);
}

// ---------------------------------------------------------------------------
// resolveScope tests
// ---------------------------------------------------------------------------

describe('resolveScope', () => {
  it('auto-selects when only one scope exists and no scopeKey given', async () => {
    await writeManifest([scope1]);
    const result = await resolveScope(tmpDir);
    expect(result.key).toBe('scope-1');
    expect(result.label).toBe('src');
  });

  it('uses globalScopeKey when multiple scopes and no --scope', async () => {
    await writeManifest([scope1, scope2]);
    const result = await resolveScope(tmpDir);
    expect(result.key).toBe('scope-1');
  });

  it('accepts the synthetic "global" scope alias', async () => {
    const big: QueryScopeEntry = { ...scope1, key: 'big', label: 'full src', entityCount: 300 };
    const small: QueryScopeEntry = { ...scope1, key: 'small', label: 'partial', entityCount: 50 };
    const manifest: QueryManifest = {
      version: '1.1',
      generatedAt: new Date().toISOString(),
      globalScopeKey: 'big',
      scopes: [small, big],
    };
    const manifestDir = path.join(tmpDir, 'query');
    await fs.ensureDir(manifestDir);
    await fs.writeJson(path.join(manifestDir, 'manifest.json'), manifest);
    const result = await resolveScope(tmpDir, 'global');
    expect(result.key).toBe('big');
  });

  it('throws when multiple scopes exist but no global scope is defined', async () => {
    const manifestDir = path.join(tmpDir, 'query');
    await fs.ensureDir(manifestDir);
    await fs.writeJson(path.join(manifestDir, 'manifest.json'), {
      version: '1.1',
      generatedAt: new Date().toISOString(),
      scopes: [scope1, scope2],
    });

    await expect(resolveScope(tmpDir)).rejects.toThrow(/No global query scope configured/);
    await expect(resolveScope(tmpDir)).rejects.not.toThrow(/--scope/);
  });

  it('throws when unknown scope key is given', async () => {
    await writeManifest([scope1]);
    await expect(resolveScope(tmpDir, 'nonexistent')).rejects.toThrow(
      'Scope "nonexistent" not found'
    );
  });

  it('uses MCP-neutral guidance when the global alias is unavailable', async () => {
    const manifestDir = path.join(tmpDir, 'query');
    await fs.ensureDir(manifestDir);
    await fs.writeJson(path.join(manifestDir, 'manifest.json'), {
      version: '1.1',
      generatedAt: new Date().toISOString(),
      scopes: [scope1, scope2],
    });

    await expect(resolveScope(tmpDir, 'global')).rejects.toThrow(
      /pass scope parameter explicitly/i
    );
    await expect(resolveScope(tmpDir, 'global')).rejects.not.toThrow(/--scope/);
  });

  it('selects the correct scope when key matches', async () => {
    await writeManifest([scope1, scope2]);
    const result = await resolveScope(tmpDir, 'scope-2');
    expect(result.key).toBe('scope-2');
    expect(result.label).toBe('lib');
  });

  it('selects scope by label substring match', async () => {
    await writeManifest([scope1, scope2]);
    const result = await resolveScope(tmpDir, 'lib');
    expect(result.key).toBe('scope-2');
  });

  it('throws when manifest does not exist', async () => {
    await expect(resolveScope(tmpDir)).rejects.toThrow('No query data found');
  });

  it('throws when manifest has zero scopes', async () => {
    await writeManifest([]);
    await expect(resolveScope(tmpDir)).rejects.toThrow('No query scopes available');
  });
});

// ---------------------------------------------------------------------------
// loadEngine tests
// ---------------------------------------------------------------------------

describe('loadEngine', () => {
  it('builds index when arch-index.json is missing', async () => {
    const archJson = makeArchJson();
    await writeManifest([scope1]);
    await writeScopeArchJson(scope1.key, archJson);

    const { engine } = await loadEngine(tmpDir);
    expect(engine.findEntity('Alpha')).toHaveLength(1);

    // Verify that arch-index.json was persisted
    const indexPath = path.join(tmpDir, 'query', scope1.key, 'arch-index.json');
    expect(await fs.pathExists(indexPath)).toBe(true);
  });

  it('uses existing index when hash matches', async () => {
    const archJson = makeArchJson();
    await writeManifest([scope1]);
    const { archJsonHash } = await writeScopeArchJson(scope1.key, archJson);
    await writeScopeArchIndex(scope1.key, archJson, archJsonHash);

    const { engine } = await loadEngine(tmpDir);
    expect(engine.findEntity('Alpha')).toHaveLength(1);
  });

  it('loads an old index written before entityTypes existed (backward compatible)', async () => {
    const archJson = makeArchJson();
    await writeManifest([scope1]);
    const { archJsonHash } = await writeScopeArchJson(scope1.key, archJson);

    // Simulate an arch-index.json from before the entityTypes field: same
    // version/hash, but no entityTypes key.
    const scopeDir = path.join(tmpDir, 'query', scope1.key);
    const legacyIndex = buildArchIndex(archJson, archJsonHash) as unknown as Record<
      string,
      unknown
    >;
    delete legacyIndex.entityTypes;
    await fs.writeJson(path.join(scopeDir, 'arch-index.json'), legacyIndex);

    // Loading must not throw, and the index must be used as-is (not rebuilt).
    const { engine } = await loadEngine(tmpDir);
    expect(engine.findEntity('Alpha')).toHaveLength(1);

    const loadedIndex = await fs.readJson(path.join(scopeDir, 'arch-index.json'));
    expect(loadedIndex.entityTypes).toBeUndefined();
    expect(loadedIndex.archJsonHash).toBe(archJsonHash);
  });

  it('rebuilds index when hash mismatches', async () => {
    const archJson = makeArchJson();
    await writeManifest([scope1]);
    await writeScopeArchJson(scope1.key, archJson);

    // Write an index with a wrong hash
    const scopeDir = path.join(tmpDir, 'query', scope1.key);
    const staleIndex = buildArchIndex(archJson, 'wrong-hash');
    await fs.writeJson(path.join(scopeDir, 'arch-index.json'), staleIndex);

    const { engine } = await loadEngine(tmpDir);
    // Engine should still work correctly after rebuild
    expect(engine.findEntity('Alpha')).toHaveLength(1);

    // Verify the index was rewritten with correct hash
    const rewrittenIndex = await fs.readJson(path.join(scopeDir, 'arch-index.json'));
    const archJsonContent = await fs.readFile(path.join(scopeDir, 'arch.json'), 'utf-8');
    const correctHash = crypto.createHash('sha256').update(archJsonContent).digest('hex');
    expect(rewrittenIndex.archJsonHash).toBe(correctHash);
  });

  it('throws when arch.json is missing for the scope', async () => {
    await writeManifest([scope1]);
    // Don't write arch.json
    await expect(loadEngine(tmpDir)).rejects.toThrow('arch.json missing for scope');
  });

  it('rebuilds when arch-index.json is corrupted', async () => {
    const archJson = makeArchJson();
    await writeManifest([scope1]);
    await writeScopeArchJson(scope1.key, archJson);

    // Write corrupted index
    const scopeDir = path.join(tmpDir, 'query', scope1.key);
    await fs.writeFile(path.join(scopeDir, 'arch-index.json'), 'not valid json{{{', 'utf-8');

    const { engine } = await loadEngine(tmpDir);
    expect(engine.findEntity('Alpha')).toHaveLength(1);
  });
});

describe('loadEngine scope metadata', () => {
  it('returns key, sources and generatedAt of the resolved scope', async () => {
    await writeManifest([scope1, scope2]);
    await writeScopeArchJson('scope-2', makeArchJson());

    const ctx = await loadEngine(tmpDir, 'scope-2');

    const manifest = (await fs.readJson(
      path.join(tmpDir, 'query', 'manifest.json')
    )) as QueryManifest;
    expect(ctx.scopeInfo).toMatchObject({
      key: 'scope-2',
      label: 'lib',
      sources: ['./lib'],
      generatedAt: manifest.generatedAt,
    });
    // loadEngine always attaches a snapshot-vs-HEAD verdict (see staleness tests
    // in tests/unit/cli/mcp/mcp-server.test.ts); the exact value depends on
    // whether the temp dir happens to sit inside a git work tree.
    expect(ctx.scopeInfo.staleness).toBeDefined();
    expect(['fresh', 'stale', 'not-checked']).toContain(ctx.scopeInfo.staleness?.status);
  });

  it('lists every manifest scope with its entity count', async () => {
    await writeManifest([scope1, scope2]);
    await writeScopeArchJson('scope-1', makeArchJson());

    const ctx = await loadEngine(tmpDir);

    expect(ctx.scopeInfo.key).toBe('scope-1');
    expect(ctx.availableScopes).toEqual([
      { key: 'scope-1', label: 'src', entityCount: 100 },
      { key: 'scope-2', label: 'lib', entityCount: 30 },
    ]);
  });

  it('carries parentScopeKey from the manifest into the scope listing', async () => {
    await writeManifest([{ ...scope1, parentScopeKey: 'root0001' }, scope2]);
    await writeScopeArchJson('scope-1', makeArchJson());

    const ctx = await loadEngine(tmpDir);

    expect(ctx.scopeEntry.parentScopeKey).toBe('root0001');
    expect(ctx.availableScopes.find((s) => s.key === 'scope-1')?.parentScopeKey).toBe('root0001');
    // Scopes without a parent keep the field absent rather than empty.
    expect(ctx.availableScopes.find((s) => s.key === 'scope-2')).not.toHaveProperty(
      'parentScopeKey'
    );
  });

  it('loads a legacy 1.0 manifest (no parentScopeKey anywhere)', async () => {
    await fs.outputJson(path.join(tmpDir, 'query', 'manifest.json'), {
      version: '1.0',
      generatedAt: new Date().toISOString(),
      globalScopeKey: 'scope-1',
      scopes: [scope1, scope2],
    });

    const manifest = await readManifest(tmpDir);

    expect(manifest.version).toBe('1.0');
    expect(manifest.scopes.map((s) => s.key)).toEqual(['scope-1', 'scope-2']);
    expect(manifest.scopes.every((s) => !('parentScopeKey' in s))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Scope-resolution marker
//
// `scopeResolution` records HOW the answered scope was chosen. An implicit
// auto-selection is reported (`implicit`) rather than refused, so callers can
// tell "I asked for this scope" from "the loader picked one for me".
// ---------------------------------------------------------------------------

describe('loadEngine scopeResolution', () => {
  it('marks an auto-selected scope as implicit and still reports staleness', async () => {
    await writeManifest([scope1]);
    await writeScopeArchJson(scope1.key, makeArchJson());

    const ctx = await loadEngine(tmpDir);

    expect(ctx.scopeInfo.scopeResolution).toBe('implicit');
    expect(ctx.scopeInfo.scopeKey).toBe(ctx.scopeInfo.key);
    expect(ctx.scopeInfo.staleness?.status).toBeDefined();
  });

  it('marks an explicitly requested scope as explicit', async () => {
    await writeManifest([scope1, scope2]);
    await writeScopeArchJson(scope2.key, makeArchJson());

    const ctx = await loadEngine(tmpDir, 'scope-2');

    expect(ctx.scopeInfo.scopeResolution).toBe('explicit');
    expect(ctx.scopeInfo.scopeKey).toBe(ctx.scopeInfo.key);
    expect(ctx.scopeInfo.staleness?.status).toBeDefined();
  });

  it('marks the synthetic global alias as global', async () => {
    await writeManifest([scope1, scope2]);
    await writeScopeArchJson(scope1.key, makeArchJson());

    const ctx = await loadEngine(tmpDir, 'global');

    expect(ctx.scopeInfo.scopeResolution).toBe('global');
    expect(ctx.scopeInfo.scopeKey).toBe(ctx.scopeInfo.key);
    expect(ctx.scopeInfo.staleness?.status).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Published query scope resolution contract
//
// The contract page documents the fields downstream consumers may read. These
// cases parse its machine-readable block and compare it field-for-field with
// the type exported from the package entry point, so a field that exists only
// in prose (the original `staleScope` bug) turns this suite red.
// ---------------------------------------------------------------------------

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONTRACT_PAGE = path.resolve(
  HERE,
  '..',
  '..',
  '..',
  '..',
  'docs',
  'user-guide',
  'query-scope-contract.md'
);

const CONTRACT_BLOCK_BEGIN = '<!-- scope-resolution-contract:begin -->';
const CONTRACT_BLOCK_END = '<!-- scope-resolution-contract:end -->';

/** Top-level contract field names, derived from the exported runtime map. */
const CONTRACT_FIELD_NAMES = Object.keys(QUERY_SCOPE_RESOLUTION_CONTRACT_FIELDS);

interface ContractFieldBlock {
  /** Unindented fields, in document order. */
  topLevel: string[];
  /** Indented children per top-level field. */
  nested: Record<string, string[]>;
  /** Dotted paths of fields marked optional (`name?:`). */
  optional: string[];
}

/** Parse the machine-readable field block out of the contract page. */
function extractContractFieldBlock(markdown: string): ContractFieldBlock {
  const start = markdown.indexOf(CONTRACT_BLOCK_BEGIN);
  const end = markdown.indexOf(CONTRACT_BLOCK_END);
  if (start < 0 || end < 0 || end <= start) {
    throw new Error(
      `contract field block markers (${CONTRACT_BLOCK_BEGIN} … ${CONTRACT_BLOCK_END}) are missing or out of order`
    );
  }
  const block: ContractFieldBlock = { topLevel: [], nested: {}, optional: [] };
  let parent: string | undefined;
  for (const raw of markdown.slice(start + CONTRACT_BLOCK_BEGIN.length, end).split('\n')) {
    const top = /^([A-Za-z_][A-Za-z0-9_]*):/.exec(raw);
    if (top) {
      parent = top[1];
      block.topLevel.push(parent);
      block.nested[parent] = [];
      continue;
    }
    const child = /^\s+([A-Za-z_][A-Za-z0-9_]*)(\?)?:/.exec(raw);
    if (child && parent) {
      block.nested[parent].push(child[1]);
      if (child[2]) block.optional.push(`${parent}.${child[1]}`);
    }
  }
  return block;
}

/**
 * Field-for-field comparison: `documented` is the field block, `typed` is the
 * exported contract's property list. Any field on either side that the other
 * lacks makes `ok` false.
 */
function compareContractFields(
  documented: readonly string[],
  typed: readonly string[]
): { ok: boolean; missingFromDoc: string[]; undocumented: string[] } {
  const documentedSet = new Set(documented);
  const typedSet = new Set(typed);
  const missingFromDoc = typed.filter((field) => !documentedSet.has(field));
  const undocumented = documented.filter((field) => !typedSet.has(field));
  return {
    ok:
      missingFromDoc.length === 0 &&
      undocumented.length === 0 &&
      documented.length === typed.length,
    missingFromDoc,
    undocumented,
  };
}

/** Project the runtime scope metadata onto the published contract. */
function toContract(info: ResolvedScopeInfo): ScopeResolutionContract | undefined {
  if (!info.staleness || !info.scopeResolution) return undefined;
  return {
    scopeKey: info.scopeKey,
    generatedAt: info.generatedAt,
    staleness: info.staleness,
    scopeResolution: info.scopeResolution,
  };
}

describe('query scope resolution contract', () => {
  it('exposes scopeKey as an alias of key and a three-state staleness verdict', async () => {
    await writeManifest([scope1, scope2]);
    await writeScopeArchJson('scope-2', makeArchJson());

    const ctx = await loadEngine(tmpDir, 'scope-2');

    expect(ctx.scopeInfo.scopeKey).toBe('scope-2');
    expect(ctx.scopeInfo.scopeKey).toBe(ctx.scopeInfo.key);

    const status: StalenessStatus | undefined = ctx.scopeInfo.staleness?.status;
    expect(['fresh', 'stale', 'not-checked']).toContain(status);

    // The real result satisfies the published contract shape.
    const contract = toContract(ctx.scopeInfo);
    expect(contract).toBeDefined();
    expect(contract?.scopeKey).toBe(ctx.scopeInfo.key);
    expect(contract?.generatedAt).toBe(ctx.scopeInfo.generatedAt);
    expect(contract?.staleness.status).toBe(status);
    expect(contract?.scopeResolution).toBe('explicit');
  });

  it('re-exports the resolution surface from the package entry point', () => {
    expect(resolveScopeFromEntry).toBe(resolveScope);
    const info: StalenessInfo = computeStaleness('2026-01-01T00:00:00.000Z', undefined);
    expect(info.status).toBe('not-checked');
    expect(CONTRACT_FIELD_NAMES).toEqual([
      'scopeKey',
      'generatedAt',
      'staleness',
      'scopeResolution',
    ]);
    // Each entry maps the field to its own name, so a typo cannot hide here.
    for (const [field, spelling] of Object.entries(QUERY_SCOPE_RESOLUTION_CONTRACT_FIELDS)) {
      expect(spelling).toBe(field);
    }
  });

  it('documents exactly the contract type fields, field-for-field', () => {
    const markdown = fs.readFileSync(CONTRACT_PAGE, 'utf8');
    const block = extractContractFieldBlock(markdown);

    expect(block.topLevel).toEqual([...CONTRACT_FIELD_NAMES]);
    expect(compareContractFields(block.topLevel, CONTRACT_FIELD_NAMES)).toEqual({
      ok: true,
      missingFromDoc: [],
      undocumented: [],
    });

    // Nested staleness fields exist on StalenessInfo; `status` is the
    // three-state verdict and `hint` is optional.
    expect(block.nested.staleness).toEqual(['status', 'hint']);
    expect(block.optional).toContain('staleness.hint');
    expect(markdown).toContain('fresh | stale | not-checked');

    // The page must state outright that the boolean field does not exist.
    expect(markdown).toContain('不存在');
    expect(markdown).toContain('staleScope');

    // An implicit selection is reported by scopeResolution and is never refused:
    // the page documents both the marker and the report-not-refuse semantics.
    expect(block.topLevel).toContain('scopeResolution');
    expect(markdown).toContain('scopeResolution');
    expect(markdown).toContain('implicit');
    expect(markdown).not.toContain('refuses a stale implicit default');
  });

  it('negative control: a documented staleScope field turns the comparison red', () => {
    const comparison = compareContractFields(
      ['scopeKey', 'generatedAt', 'staleScope'],
      CONTRACT_FIELD_NAMES
    );

    expect(comparison.ok).toBe(false);
    expect(comparison.undocumented).toEqual(['staleScope']);
    expect(comparison.missingFromDoc).toEqual(['staleness', 'scopeResolution']);
  });
});

// ---------------------------------------------------------------------------
// Default-scope freshness regression
// ---------------------------------------------------------------------------

const STALE_GLOBAL: QueryScopeEntry = {
  key: 'root-stale',
  label: 'repo (typescript)',
  kind: 'parsed',
  sources: ['./repo'],
  language: 'typescript',
  entityCount: 6151,
  relationCount: 0,
  hasAtlasExtension: false,
  generatedAt: '2026-11-04T08:26:15.486Z',
};

const FRESH_CHILD: QueryScopeEntry = {
  ...STALE_GLOBAL,
  key: 'child-fresh',
  label: 'src (typescript)',
  sources: ['./repo/packages/quay/src'],
  entityCount: 1177,
  generatedAt: '2026-12-05T15:53:23.895Z',
};

describe('default scope freshness', () => {
  it('refuses an implicit default scope that predates a scope nested inside it', async () => {
    await writeManifest([STALE_GLOBAL, FRESH_CHILD]);

    const error = await resolveScope(tmpDir).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(StaleDefaultScopeError);
    expect((error as StaleDefaultScopeError).freshness.staleScope).toBe(true);
    expect((error as StaleDefaultScopeError).freshness.freshestDescendant).toEqual({
      key: 'child-fresh',
      generatedAt: '2026-12-05T15:53:23.895Z',
    });
    // The refusal names the scopes a caller can retry with — not just "pass scope".
    expect((error as Error).message).toContain('root-stale');
    expect((error as Error).message).toContain('child-fresh');
  });

  it('loadEngine() refuses the same implicit default (the defect was an MCP reading)', async () => {
    await writeManifest([STALE_GLOBAL, FRESH_CHILD]);
    await expect(loadEngine(tmpDir)).rejects.toBeInstanceOf(StaleDefaultScopeError);
  });

  it('answers an EXPLICIT stale scope and marks it stale in scopeInfo', async () => {
    await writeManifest([STALE_GLOBAL, FRESH_CHILD]);
    await writeScopeArchJson('root-stale', makeArchJson());

    const ctx = await loadEngine(tmpDir, 'root-stale');

    expect(ctx.scopeInfo.key).toBe('root-stale');
    expect(ctx.scopeInfo.generatedAt).toBe('2026-11-04T08:26:15.486Z');
    expect(ctx.scopeInfo.freshness).toMatchObject({
      scopeKey: 'root-stale',
      generatedAt: '2026-11-04T08:26:15.486Z',
      explicitScope: true,
      staleScope: true,
    });
  });

  it('answers a default scope that is as new as (or newer than) every nested scope', async () => {
    await writeManifest([
      { ...STALE_GLOBAL, key: 'root-fresh', generatedAt: '2026-12-05T15:53:32.639Z' },
      FRESH_CHILD,
    ]);
    await writeScopeArchJson('root-fresh', makeArchJson());

    const loaded = await loadEngine(tmpDir);

    expect(loaded.scopeInfo.freshness).toMatchObject({ scopeKey: 'root-fresh', staleScope: false });
  });

  it('only counts nested scopes: a fresher DISJOINT scope does not make the default stale', async () => {
    const freshElsewhere: QueryScopeEntry = {
      ...FRESH_CHILD,
      key: 'elsewhere-fresh',
      label: 'other (typescript)',
      sources: ['./elsewhere'],
    };
    await writeManifest([STALE_GLOBAL, freshElsewhere]);
    await writeScopeArchJson('root-stale', makeArchJson());

    const ctx = await loadEngine(tmpDir);

    expect(ctx.scopeInfo.key).toBe('root-stale');
    expect(ctx.scopeInfo.freshness?.staleScope).toBe(false);
  });

  it('reports NOT-EVALUATED (null), not "fresh", when a timestamp is missing', () => {
    const undated: QueryScopeEntry = { ...STALE_GLOBAL, generatedAt: undefined };
    const freshness = computeScopeFreshness(
      { version: '1.1', generatedAt: '2026-12-05T00:00:00.000Z', scopes: [undated, FRESH_CHILD] },
      undated,
      false,
      '/tmp'
    );

    expect(freshness.staleScope).toBeNull();
    expect(freshness.reason).toContain('no parseable generatedAt');
  });

  it('a manifest with no nested scopes is never stale', async () => {
    await writeManifest([
      FRESH_CHILD,
      { ...STALE_GLOBAL, key: 'other-root', sources: ['./other'] },
    ]);
    await writeScopeArchJson(FRESH_CHILD.key, makeArchJson());

    const ctx = await loadEngine(tmpDir);

    expect(ctx.scopeInfo.key).toBe(FRESH_CHILD.key);
    expect(ctx.scopeInfo.freshness?.staleScope).toBe(false);
    expect(ctx.scopeInfo.freshness?.freshestDescendant).toBeUndefined();
  });
});
