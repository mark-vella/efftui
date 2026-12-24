# Local `effectrc/*` Oxlint rules

All 62 owned AST rules live in `tools/oxlint/rules/` and run at `error` via the local `effectrc` JS plugin registered in `tools/oxlint/config.ts`.

When a rule fires, fix the code rather than adding `oxlint-disable`. For a genuine boundary exception (such as an external wire-protocol `_tag` type), add a file-scoped entry at the end of `overrides` in `oxlint.config.ts` with a one-line reason.

## Effect & concurrency (25)

| Rule | Enforces |
| --- | --- |
| [`effectrc/hoist-schema-compile`](rules/hoist-schema-compile.ts) | Hoist Schema decoders, encoders, guards, and assertions to module-level constants instead of recompiling a per-call schema inside a function body. |
| [`effectrc/no-dynamic-log-message`](rules/no-dynamic-log-message.ts) | Require a string literal as the message of `Effect.log*`; put values in `Effect.annotateLogs`, where a logger can check each field. |
| [`effectrc/no-eager-acquire`](rules/no-eager-acquire.ts) | Construct a resource inside the Effect.acquireRelease acquire Effect, not before it. |
| [`effectrc/no-effect-run-in-tests`](rules/no-effect-run-in-tests.ts) | Run Effects in tests through it.effect or it.layer instead of Effect.run*, a runtime's run* methods, or ManagedRuntime.make. |
| [`effectrc/no-fixed-wait-in-tests`](rules/no-fixed-wait-in-tests.ts) | Bans fixed waits in tests (a waited or stored Effect.sleep or Bun.sleep, waitForTimeout, a timer-only Promise); use TestClock or wait on the event. |
| [`effectrc/no-hand-rolled-hex`](rules/no-hand-rolled-hex.ts) | Encode bytes as lowercase two-digit hex with `Hex.encode(bytes)` from `effect/encoding/Hex` instead of hand-rolling `.toString(16).padStart(2, "0")`. |
| [`effectrc/no-managed-runtime-in-effect`](rules/no-managed-runtime-in-effect.ts) | Create ManagedRuntime only at a non-Effect host boundary. |
| [`effectrc/no-manual-effect-error-tag`](rules/no-manual-effect-error-tag.ts) | Use Effect tagged error handlers instead of manually branching on `_tag` in a catch handler. |
| [`effectrc/no-manual-tag-comparison`](rules/no-manual-tag-comparison.ts) | Use Effect Match or Predicate helpers instead of manually branching on `_tag`. |
| [`effectrc/no-manual-tagged-construction`](rules/no-manual-tagged-construction.ts) | Construct tagged values with their existing Effect constructor instead of writing `_tag` manually. |
| [`effectrc/no-manual-tagged-type`](rules/no-manual-tagged-type.ts) | Derive tagged types from a tagged Schema or Data constructor instead of declaring `_tag` in a type or interface. |
| [`effectrc/no-per-call-cache-construction`](rules/no-per-call-cache-construction.ts) | Construct shared caches once in their owning layer. |
| [`effectrc/no-point-free-log`](rules/no-point-free-log.ts) | Call a logger in a callback: a logger that prints every argument (console.log, Console.log, Effect.log*) handed point-free to a callback that is passed an index prints the index after each line. |
| [`effectrc/no-run-collect-on-unbounded-stream`](rules/no-run-collect-on-unbounded-stream.ts) | Do not collect a clearly unbounded Stream without a terminating operation. |
| [`effectrc/no-service-constructor-imports`](rules/no-service-constructor-imports.ts) | Disallow project-local make<CapabilityName> imports outside test and spec files. |
| [`effectrc/no-service-parameters`](rules/no-service-parameters.ts) | Disallow function parameters typed as Context.Context, ManagedRuntime.ManagedRuntime, Layer.Layer, or a Context.Service declared in the same file. |
| [`effectrc/no-static-effect-service-forwarders`](rules/no-static-effect-service-forwarders.ts) | Disallow static members of an Effect service class that only yield the service and call one of its methods. |
| [`effectrc/no-unbounded-concurrency`](rules/no-unbounded-concurrency.ts) | Require finite concurrency for Effect operations over collections that can grow. |
| [`effectrc/no-unbounded-retry`](rules/no-unbounded-retry.ts) | Require Effect retry policies to have an attempt or duration bound. |
| [`effectrc/prefer-effect-match`](rules/prefer-effect-match.ts) | Use Match from Effect for chained literal ternaries over the same value. |
| [`effectrc/prefer-tagged-error-handling`](rules/prefer-tagged-error-handling.ts) | Use Effect tagged error handlers instead of `Predicate.isTagged` checks in a broad catch handler. |
| [`effectrc/require-cause-when-narrowing`](rules/require-cause-when-narrowing.ts) | Require Effect.mapError/catch/catchAll/catchCause/orElse handlers that construct a new error to keep the original error as `cause`. |
| [`effectrc/require-force-kill-after`](rules/require-force-kill-after.ts) | Name forceKillAfter on every ChildProcess.make command so a child that ignores SIGTERM cannot hold its scope open. |
| [`effectrc/tagged-error-no-message-only`](rules/tagged-error-no-message-only.ts) | Give each `Schema.TaggedError` structured typed fields (or a fixed `Schema.Literal(...)` message) instead of a sole free-form `message: Schema.String`. |
| [`effectrc/throw-in-effect-gen`](rules/throw-in-effect-gen.ts) | Disallow `throw` in the generator body of `Effect.gen`, `Effect.fn` or `Effect.fnUntraced`, where it becomes a defect instead of a typed failure. |

## Type safety & I/O boundaries (18)

| Rule | Enforces |
| --- | --- |
| [`effectrc/no-cross-package-internals`](rules/no-cross-package-internals.ts) | Reach another workspace package by its name and its `exports` map, never by a relative path into its files. |
| [`effectrc/no-raw-runtime-input`](rules/no-raw-runtime-input.ts) | Read time and random bytes through an Effect service instead of `performance.now`, `process.hrtime`, or `crypto.getRandomValues`. |
| [`effectrc/no-undeclared-package-import`](rules/no-undeclared-package-import.ts) | Declare every imported package in the package.json of the package that imports it. |
| [`effectrc/no-chained-type-assertions`](rules/no-chained-type-assertions.ts) | Disallow chained TypeScript as and angle-bracket assertions, including parenthesized chains. |
| [`effectrc/no-disabled-type-assertion-rules`](rules/no-disabled-type-assertion-rules.ts) | Disallow inline disable comments for the type-assertion rules, and disable comments that name no rule. |
| [`effectrc/no-inline-disable`](rules/no-inline-disable.ts) | Disallow inline `oxlint-disable*`, `eslint-disable*`, and `@effect-diagnostics*` directives; fix the code or add a scoped override in `oxlint.config.ts` or `tsconfig.json`. |
| [`effectrc/no-instanceof`](rules/no-instanceof.ts) | Disallow instanceof; use Schema.is, tagged refinements, or a named predicate such as Predicate.isError or Array.isArray. |
| [`effectrc/no-known-value-widening`](rules/no-known-value-widening.ts) | Disallow syntactically established values from flowing into explicitly broad or anonymous target types that discard useful evidence. |
| [`effectrc/no-object-parameters`](rules/no-object-parameters.ts) | Disallow object function parameters; inputs must use an owner-provided type and be parsed at their boundary. |
| [`effectrc/no-reflect-apply`](rules/no-reflect-apply.ts) | Disallow Reflect.apply; call typed functions directly or model dynamic dispatch behind an interface. |
| [`effectrc/no-reflect-get`](rules/no-reflect-get.ts) | Disallow Reflect.get; use typed property access or parse dynamic input into a domain type. |
| [`effectrc/no-runtime-typeof`](rules/no-runtime-typeof.ts) | Disallow runtime typeof checks; external values must be decoded into meaningful types at their I/O boundary. |
| [`effectrc/no-unknown-parameters`](rules/no-unknown-parameters.ts) | Disallow explicitly unknown function parameters except `cause` and type-predicate subjects; decode unknown input at its I/O boundary instead. |
| [`effectrc/no-unknown-returns`](rules/no-unknown-returns.ts) | Disallow functions whose explicit return contract is unknown or Promise<unknown>. |
| [`effectrc/no-unknown-type-aliases`](rules/no-unknown-type-aliases.ts) | Disallow type aliases whose resolved type is unknown; unknown must remain visible at an allowed boundary. |
| [`effectrc/no-unsafe-dictionary-type`](rules/no-unsafe-dictionary-type.ts) | Disallow object-dictionary contracts whose direct value type is unknown, any, object, {}, or a union/alias containing one of those escape hatches. |
| [`effectrc/no-widen-then-assert`](rules/no-widen-then-assert.ts) | Disallow local const flows that explicitly widen a known value before asserting the widened binding to a narrower type. |
| [`effectrc/require-safety-comment-for-type-assertion`](rules/require-safety-comment-for-type-assertion.ts) | Require a nearby SAFETY comment for every TypeScript type assertion except const assertions. |

## Testing (11)

| Rule | Enforces |
| --- | --- |
| [`effectrc/no-existence-only-tests`](rules/no-existence-only-tests.ts) | Disallow a test whose only assertions are existence checks (`toBeDefined`, `toBeTruthy`, `not.toBeNull`, `not.toBeUndefined`, and the `assert.*` equivalents). |
| [`effectrc/no-flake-masking`](rules/no-flake-masking.ts) | Disallow Vitest and `@effect/vitest` test retries (`retry > 0`, `flakyTest`) and explicit test or hook timeouts that hide missing completion signals. |
| [`effectrc/no-global-writes-in-tests`](rules/no-global-writes-in-tests.ts) | Disallow writing to `globalThis`, `global`, `window`, or `self` in tests, by assignment, `delete`, `Object.assign`, or `Object.defineProperty`. |
| [`effectrc/no-layer-mock`](rules/no-layer-mock.ts) | Disallow `Layer.mock` partial Proxy mocks in tests; provide a complete fake implementation with `Layer.succeed` or `Layer.effect`. |
| [`effectrc/no-module-mocking`](rules/no-module-mocking.ts) | Disallow Vitest and Jest module mocking; tests must replace dependencies through real interfaces. |
| [`effectrc/no-only-tests`](rules/no-only-tests.ts) | disallow focused/only tests |
| [`effectrc/no-source-text-assertions`](rules/no-source-text-assertions.ts) | Disallow tests that read a source file through `node:fs` or Effect's `FileSystem` and assert on its text. |
| [`effectrc/no-tautological-assertions`](rules/no-tautological-assertions.ts) | Disallow asserting a constant or literal against itself: `expect(1).toBe(1)`, `expect(LIMIT).toBe(LIMIT)`, or a `const` compared with the literal the same file gives it. |
| [`effectrc/no-test-code-in-src`](rules/no-test-code-in-src.ts) | Disallow test files, imports from test directories, and test-named exports such as `layerTest` inside production source directories. |
| [`effectrc/no-unsignaled-poll`](rules/no-unsignaled-poll.ts) | Disallow `expect.poll` and `vi.waitFor` polling of spies or request recorders; await the producer or complete a `Deferred`. |
| [`effectrc/require-effect-test-assertion`](rules/require-effect-test-assertion.ts) | Require an assertion in each `it.effect` and `it.live` test from `@effect/vitest`, including tests inside `layer` callbacks. `additionalAssertFunctionNames` adds a project's own assertion helpers. |

## Code quality & readability (8)

| Rule | Enforces |
| --- | --- |
| [`effectrc/global-data`](rules/global-data.ts) | Flag exported mutable module state: exported `let`/`var`, or exported objects, arrays, Maps, and Sets mutated in the file (Refactoring, Global Data). |
| [`effectrc/no-array-filter-map`](rules/no-array-filter-map.ts) | Disallow adjacent array filter/map passes in favor of lazy iterator helpers or a single transformation. |
| [`effectrc/no-conditional-empty-object-spread`](rules/no-conditional-empty-object-spread.ts) | Disallow object spreads that conditionally spread an empty object to omit fields. |
| [`effectrc/no-reduce-accumulator-copy`](rules/no-reduce-accumulator-copy.ts) | Disallow copying growing reducer accumulators with Object.assign, Array.from, or array copy methods. |
| [`effectrc/no-shape-in-symbol-names`](rules/no-shape-in-symbol-names.ts) | Disallow the case-insensitive substring "shape" in JavaScript, TypeScript, private, and JSX symbol names. |
| [`effectrc/repeated-switches`](rules/repeated-switches.ts) | Flag a discriminant expression that is switched on, or compared in if/else or ternary chains, over the same cases in several places in one file (Refactoring, Repeated Switches). |
| [`effectrc/require-readable-spacing`](rules/require-readable-spacing.ts) | Require readable spacing between declarations and logical statement groups. |
| [`effectrc/require-use-effect-arguments`](rules/require-use-effect-arguments.ts) | Require a dependency array on React `useEffect` calls. |
