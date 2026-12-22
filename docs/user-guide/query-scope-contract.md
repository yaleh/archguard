# Query scope resolution contract

Every query answers from a **resolved scope**: one entry of
`.archguard/query/manifest.json` chosen from the `scope` argument (exact key,
label substring, `global`, or the synthetic `merged` view). The scope-resolution
result is the metadata object attached to the query context —
`QueryContext.scopeInfo` (`ResolvedScopeInfo`), produced by `loadEngine()` and
`resolveScope()` in `src/cli/query/engine-loader.ts`.

That object is a public contract: downstream consumers (for example quay's
architecture probes) read it to know *which* scope a reading came from and
*whether that reading is current*. The symbols below are exported from the
package entry point, so they are present in `dist/index.d.ts`:

- `resolveScope`, `computeStaleness`
- `ResolvedScopeInfo`, `ScopeResolution`, `ScopeResolutionContract`
- `StalenessInfo`, `StalenessStatus`
- `QUERY_SCOPE_RESOLUTION_CONTRACT_FIELDS`

## Machine-readable field block

The block between the two markers is parsed by
`tests/unit/cli/query/engine-loader.test.ts`. Its top-level fields must match the
properties of `ScopeResolutionContract` field-for-field — a field documented but
absent from the type (or present in the type but undocumented) turns the test
red. Nested fields (indented) are properties of the parent field's type.

<!-- scope-resolution-contract:begin -->
scopeKey: string
generatedAt: string
staleness: object
  status: fresh | stale | not-checked
  hint?: string
scopeResolution: explicit | implicit | global | merged
<!-- scope-resolution-contract:end -->

## Field semantics

### `scopeKey`

The resolved scope's key, exactly as it appears under `.archguard/query/<key>/`
and in the manifest. It is an alias of `ResolvedScopeInfo.key`:
`scopeKey === key` on every result returned by `loadEngine`. Use `scopeKey` when
you pass a scope back into a later query.

### `generatedAt`

ISO-8601 timestamp of the analysis that produced *this scope* (the manifest's
`generatedAt`). This is the snapshot time, not the time of the query.

### `staleness.status`

The snapshot-vs-git-HEAD verdict, one of exactly three values:

| status        | meaning |
|---------------|---------|
| `fresh`       | The snapshot was generated at or after the current HEAD commit — the readings describe the current tree. |
| `stale`       | The snapshot predates the current HEAD commit — readings come from an older tree. `staleness.hint` carries the re-run instruction. |
| `not-checked` | Git (or a parseable timestamp) was unavailable, so no claim is made either way. Never treat this as `fresh`. |

Compute the value from the commit times: `computeStaleness(generatedAt, head)`.

### `staleness.hint` (optional)

An actionable explanation. Present for `stale` (naming the snapshot time and the
HEAD commit to re-run against) and for `not-checked` diagnostics.

### `scopeResolution`

How the answered scope was selected:

| value      | meaning |
|------------|---------|
| `explicit` | The caller passed a real scope key or label. |
| `implicit` | The caller passed no scope, so one was auto-selected (the only scope, or the manifest's `globalScopeKey`). |
| `global`   | The caller passed the synthetic `global` alias. |
| `merged`   | The caller passed the synthetic `merged` alias. |

`implicit` is a **report, not a refusal**. An implicitly selected scope is still
answered when its snapshot is stale: the result carries
`scopeResolution: "implicit"` together with `staleness.status: "stale"`, and it
is the caller's job to decide whether to re-run the analysis. This loader never
refuses a stale snapshot merely because the scope was chosen implicitly.
Check `staleness.status` for freshness; `scopeResolution` only tells you *how*
the scope was chosen.

## There is no `staleScope` field

The contract deliberately has **no boolean `staleScope` field** — 不存在
`staleScope` 字段. A probe written against `scopeInfo.staleScope` reads
`undefined` and its predicate silently evaluates as false forever, which looks
exactly like "the snapshot is fine". Judge freshness by reading
**`staleness.status`** instead:

```ts
const stale = scopeInfo.staleness?.status === 'stale';
```

Treat `not-checked` as "unknown", not as "fresh".
