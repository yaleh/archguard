/**
 * ArchGuard - Automated Architecture Documentation Generator
 * Main entry point for the library
 */

export * from './types/index.js';
export * from './parser/index.js';
export * from './utils/index.js';
export * from './analysis/slice-delta/index.js';

// ---------------------------------------------------------------------------
// Query scope resolution contract
//
// The scope a query was resolved against is a public, documented surface:
// downstream consumers read its key, the snapshot timestamp, and the
// snapshot-vs-HEAD verdict. These symbols are re-exported here so they land in
// `dist/index.d.ts`; the contract page is docs/user-guide/query-scope-contract.md
// and the field block there is checked against these declarations by
// tests/unit/cli/query/engine-loader.test.ts.
// ---------------------------------------------------------------------------
import type { ScopeResolutionContract } from './cli/query/engine-loader.js';

export { computeStaleness, resolveScope } from './cli/query/engine-loader.js';
export type {
  GitHeadInfo,
  ResolvedScopeInfo,
  ScopeResolution,
  ScopeResolutionContract,
  StalenessInfo,
  StalenessStatus,
} from './cli/query/engine-loader.js';

/**
 * Field names of {@link ScopeResolutionContract}, in the order the contract page
 * documents them.
 *
 * The `satisfies Record<keyof ScopeResolutionContract, keyof ScopeResolutionContract>`
 * clause is the mechanical link between this runtime map and the interface:
 * adding a field to one side without the other fails `npm run type-check` (a
 * missing key is a missing property; an extra key is an excess property). Each
 * entry maps the field name to itself, so the map also pins the exact spelling
 * into `dist/index.d.ts`.
 */
export const QUERY_SCOPE_RESOLUTION_CONTRACT_FIELDS = {
  scopeKey: 'scopeKey',
  generatedAt: 'generatedAt',
  staleness: 'staleness',
  scopeResolution: 'scopeResolution',
} as const satisfies Record<keyof ScopeResolutionContract, keyof ScopeResolutionContract>;
