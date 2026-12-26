# anti-slop (vendored)

- Source: https://github.com/dmmulroy/anti-slop
- Commit: `63dbb09f73438e550a6991dc6d778f979ffbf183` (2026-11-20), copied from `skills/install-anti-slop/assets/anti-slop/`
  as is, except as below.
- Licence: MIT (`LICENSE`). `vendor/eslint-stylistic/` keeps its own `LICENSE` and `UPSTREAM.md`.
- Loaded by `oxlint.config.ts` (`jsPlugins`): `index.ts` as `anti-slop`, `effect/index.ts` as `anti-slop-effect`.
- Needs `@oxlint/plugins` pinned to the same version as `oxlint` (both in the `development` catalog in `package.json`).
  Bump them together.
- Updated from `c44ef22ca116d0ba62a3ff663a0bd13a3f3fa40b` by a three-way merge against that commit. Upstream changed
  `rules/require-readable-spacing.ts` (consecutive single-line bindings stay grouped) and
  `vendor/eslint-stylistic/padding-line-between-statements.ts` and its `UPSTREAM.md`; all three are taken as is.

## Deviations

Only one copy of each rule. `@cloudflare/oxlint-config` (through `@nkzw/oxlint-config`'s `quality` plugin, "Adapted from
anti-slop at `13909c9`", the commit before this one, which only changed docs) already ships these twelve, so they were
removed from `rules/` and `index.ts`, with the shared helpers only they used (`array-method`, `dictionary-types`,
`lexical-type-parameters`, `reflect-method`, `type-alias-resolution`):

| anti-slop                            | kept as                                      |
| ------------------------------------ | -------------------------------------------- |
| `no-array-filter-map`                | `quality/no-array-filter-map`                |
| `no-chained-type-assertions`         | `quality/no-chained-type-assertions`         |
| `no-conditional-empty-object-spread` | `quality/no-conditional-empty-object-spread` |
| `no-known-value-widening`            | `quality/no-known-value-widening`            |
| `no-object-parameters`               | `quality/no-object-parameters`               |
| `no-reduce-accumulator-copy`         | `quality/no-reduce-accumulator-copy`         |
| `no-reflect-apply`                   | `quality/no-reflect-apply`                   |
| `no-reflect-get`                     | `quality/no-reflect-get`                     |
| `no-unknown-returns`                 | `quality/no-unknown-returns`                 |
| `no-unknown-type-aliases`            | `quality/no-unknown-type-aliases`            |
| `no-unsafe-dictionary-type`          | `quality/no-unsafe-dictionary-type`          |
| `no-widen-then-assert`               | `quality/no-widen-then-assert`               |
| companion `oxc/no-accumulating-spread` | already on in `@cloudflare/oxlint-config`  |

`effect/rules/no-service-constructor-imports.ts`: `isProjectLocalImport` also accepts `@efftui/` specifiers. Upstream
treats only `./` and `../` as project-local and documents package aliases as a limitation; this repository imports
across directories through the `@efftui/*` tsconfig path alias for `src/*`, so without the change the rule would only
see sibling imports. Covered by the service-constructor case in `src/lint-policy.test.ts`.

`tools/oxlint/efftui/` imports `shared/scope.ts` (`resolveVariable`), so keep it.

Rules here: `no-module-mocking`, `no-runtime-typeof`, `no-shape-in-symbol-names`, `no-unknown-parameters`,
`require-readable-spacing`, `require-safety-comment-for-type-assertion`, and the five `anti-slop-effect` rules.
`oxlint.config.ts` says which are on.

## Updating

Follow upstream's `skills/install-anti-slop/references/update.md`: stage the new `src/` beside this copy, three-way merge
against the commit above, keep the deviations, then update this file. Before restoring a removed rule, check that
`@cloudflare/oxlint-config` still ships it.
