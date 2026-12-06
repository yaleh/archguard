/**
 * Scope freshness — is the scope a query resolved to the NEWEST analysis of its own subtree?
 *
 * WHY THIS EXISTS (quay routine `architecture-analysis`, finding
 * `archguard-default-scope-returns-30d-stale-snapshot`, runId
 * `architecture-analysis-1796357739647`, 2026-12-04):
 *
 * `archguard analyze` can refresh a subdirectory scope without re-parsing the root scope that
 * contains it. The manifest keeps BOTH facts: `manifest.generatedAt` moves forward on every
 * write, while each `QueryScopeEntry` keeps the timestamp of ITS OWN analysis. An unscoped
 * `archguard_detect_god_packages` call resolved to `manifest.globalScopeKey` and returned a
 * 30-day-old snapshot (`packages/quay/src` fanIn=486, generatedAt 2026-11-04) while a freshly
 * analyzed child scope (`26b300e9`, generatedAt 2026-12-05) sat in the same manifest — and the
 * response carried no `scopeKey`/`generatedAt` at all, so the staleness was invisible.
 *
 * THE READING: compare the resolved scope's OWN `generatedAt` with the freshest `generatedAt`
 * among the scopes nested inside it. Nesting is derived by the SAME containment rule the
 * manifest writer uses (`computeParentScopeKeys` in `scope-containment.ts`) — not a second path
 * heuristic, so the two cannot drift. A scope strictly older than its freshest descendant is
 * `stale`: the descendant's analysis saw files the ancestor's snapshot predates.
 *
 * THREE-VALUED, deliberately (the repo's 硬规则 3b, same rule as `evaluated:false` in the
 * analyzers): `staleScope` is `null` — NOT `false` — when a timestamp is missing or
 * unparseable, so "cannot tell" never renders the same value as "fresh". Only `true` refuses a
 * call; a manifest written before per-scope `generatedAt` existed keeps working.
 */

import path from 'path';
import type { QueryManifest, QueryScopeEntry } from './query-manifest.js';
import { computeParentScopeKeys } from './scope-containment.js';

/** A scope reference with the timestamp the comparison used. */
export interface FreshScopeRef {
  key: string;
  /** ISO-8601 `generatedAt` of that scope's own analysis. */
  generatedAt: string;
}

/**
 * Freshness verdict for the scope a query resolved to.
 *
 * `staleScope`:
 *  - `true`  — the resolved scope predates at least one scope nested inside it;
 *  - `false` — it is at least as new as every nested scope (or has none);
 *  - `null`  — not judgeable (missing/unparseable timestamp); `reason` says why.
 */
export interface ScopeFreshness {
  scopeKey: string;
  /** ISO-8601 `generatedAt` of the resolved scope's own analysis (never the manifest-wide one). */
  generatedAt: string | null;
  /** True when the caller passed an explicit `scope`; a stale EXPLICIT pick is answered, not refused. */
  explicitScope: boolean;
  /** Present only when `staleScope` is `true`: the descendant that made it stale. */
  freshestDescendant?: FreshScopeRef;
  staleScope: boolean | null;
  /** Why the verdict is `null` (or why a stale scope was flagged). */
  reason?: string;
}

/** Parse an ISO-8601 timestamp, `null` when absent or unparseable (never `0`). */
function parseTimestamp(value: string | undefined): number | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/** Whether `key` sits anywhere under `ancestorKey` in the containment tree. */
function isDescendantOf(key: string, ancestorKey: string, parents: Map<string, string>): boolean {
  const seen = new Set<string>();
  let cursor = parents.get(key);
  while (cursor !== undefined && !seen.has(cursor)) {
    if (cursor === ancestorKey) return true;
    seen.add(cursor);
    cursor = parents.get(cursor);
  }
  return false;
}

/** Every nested scope that carries a parseable `generatedAt`. */
function datedDescendants(
  manifest: QueryManifest,
  selected: QueryScopeEntry,
  projectRoot: string
): Array<FreshScopeRef & { ms: number }> {
  const parents = computeParentScopeKeys(manifest.scopes, projectRoot);
  const descendants: Array<FreshScopeRef & { ms: number }> = [];
  for (const scope of manifest.scopes) {
    if (scope.key === selected.key) continue;
    if (!isDescendantOf(scope.key, selected.key, parents)) continue;
    const generatedAt = scope.generatedAt;
    if (generatedAt === undefined) continue;
    const ms = parseTimestamp(generatedAt);
    if (ms === null) continue;
    descendants.push({ key: scope.key, generatedAt, ms });
  }
  return descendants;
}

/**
 * Judge whether `selected` is the newest analysis of its own subtree.
 *
 * `projectRoot` is the directory that contains `.archguard` — relative `sources` are resolved
 * against it, exactly as `computeParentScopeKeys` expects.
 */
export function computeScopeFreshness(
  manifest: QueryManifest,
  selected: QueryScopeEntry,
  explicitScope: boolean,
  projectRoot: string
): ScopeFreshness {
  const base: ScopeFreshness = {
    scopeKey: selected.key,
    generatedAt: selected.generatedAt ?? null,
    explicitScope,
    staleScope: null,
  };

  const selectedMs = parseTimestamp(selected.generatedAt);
  if (selectedMs === null) {
    return {
      ...base,
      reason: `Scope "${selected.key}" carries no parseable generatedAt; freshness against its child scopes was not checked.`,
    };
  }

  const descendants = datedDescendants(manifest, selected, projectRoot);
  if (descendants.length === 0) return { ...base, staleScope: false };

  const freshest = descendants.reduce((best, current) => (current.ms > best.ms ? current : best));
  if (freshest.ms <= selectedMs) return { ...base, staleScope: false };

  const freshestDescendant: FreshScopeRef = {
    key: freshest.key,
    generatedAt: freshest.generatedAt,
  };
  return {
    ...base,
    staleScope: true,
    freshestDescendant,
    reason:
      `Scope "${selected.key}" was analyzed at ${base.generatedAt}, but its child scope ` +
      `"${freshest.key}" was analyzed later (${freshest.generatedAt}). Readings from the older ` +
      'snapshot describe a tree the child analysis already moved past.',
  };
}

/** A manifest scope as listed in a refusal (key + label + its own timestamp). */
export interface ScopeChoice {
  key: string;
  label: string;
  generatedAt?: string;
}

/**
 * Refusal raised when an UNEXPLICIT query would answer from a default scope that is older than
 * a scope nested inside it.
 *
 * This is a typed error on purpose (not a generic `Error`): the MCP layer turns it into a
 * structured `{ evaluated: false, staleScope: true, ... }` payload instead of a bare message
 * string, so a caller can branch on it (硬规则 3b: "cannot answer" must not look like an answer).
 * An EXPLICIT `scope` is never refused — the caller asked for that snapshot by name.
 */
export class StaleDefaultScopeError extends Error {
  readonly freshness: ScopeFreshness;
  readonly availableScopes: ScopeChoice[];

  constructor(freshness: ScopeFreshness, scopes: QueryScopeEntry[]) {
    const freshest = freshness.freshestDescendant;
    const choices = scopes
      .filter((scope) => scope.generatedAt !== undefined)
      .sort((a, b) => (b.generatedAt ?? '').localeCompare(a.generatedAt ?? ''))
      .map((scope) => `${scope.key} (${scope.label}, generatedAt ${scope.generatedAt})`)
      .join('; ');
    super(
      `Refusing the default scope "${freshness.scopeKey}": it was analyzed at ` +
        `${freshness.generatedAt}, but the child scope "${freshest?.key}" was analyzed later ` +
        `(${freshest?.generatedAt}). Pass an explicit scope — ${choices} — or re-run ` +
        'archguard_analyze so the default scope itself is refreshed.'
    );
    this.name = 'StaleDefaultScopeError';
    this.freshness = freshness;
    this.availableScopes = scopes.map((scope) => ({
      key: scope.key,
      label: scope.label,
      ...(scope.generatedAt ? { generatedAt: scope.generatedAt } : {}),
    }));
  }
}

/** The directory whose `.archguard` the manifest lives in (`<root>/.archguard` → `<root>`). */
export function projectRootOfArchDir(archDir: string): string {
  return path.dirname(archDir);
}

/**
 * Machine-readable form of a refusal — what an MCP tool emits INSTEAD of a reading.
 *
 * `evaluated:false` + `staleScope:true` is the point: a caller that needs numbers can branch on
 * it, and nobody can mistake the payload for a fresh god-package answer. `availableScopes` is
 * ordered newest-first so the retry (pass `scope` explicitly) is a one-step action.
 */
export function staleScopeRefusalPayload(error: StaleDefaultScopeError): {
  evaluated: false;
  staleScope: true;
  scopeKey: string;
  generatedAt: string | null;
  freshestDescendant?: FreshScopeRef;
  reason: string | undefined;
  availableScopes: ScopeChoice[];
  hint: string;
} {
  const byNewest = [...error.availableScopes].sort((a, b) =>
    (b.generatedAt ?? '').localeCompare(a.generatedAt ?? '')
  );
  return {
    evaluated: false,
    staleScope: true,
    scopeKey: error.freshness.scopeKey,
    generatedAt: error.freshness.generatedAt,
    ...(error.freshness.freshestDescendant
      ? { freshestDescendant: error.freshness.freshestDescendant }
      : {}),
    reason: error.freshness.reason,
    availableScopes: byNewest,
    hint:
      'Pass `scope` explicitly (one of availableScopes, newest first) or re-run the analyze ' +
      'for the default scope so the default itself is refreshed.',
  };
}
