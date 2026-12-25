import { fileURLToPath } from "node:url"
import { defineConfig } from "oxlint"

import { withReference } from "./tools/oxlint/config.ts"

/** An absolute path, so the plugin loads from any working directory. */
const efftuiPlugin = fileURLToPath(new URL("tools/lint/efftui/index.ts", import.meta.url))

const testHooks = {
  name: "bun:test",
  importNames: ["afterAll", "afterEach", "beforeAll", "beforeEach"],
  message:
    "Register bun:test lifecycle hooks in the test file that needs them, or in the bunfig preload (src/testing/session-cleanup.ts). A hook in a shared module runs for every test file that imports it.",
}

const parentImports = {
  regex: String.raw`^\.\./`,
  message:
    "Import across directories through @efftui/<path from src>, for example @efftui/testing/effect-test.ts. Use ./ for the same directory or below.",
}

const reposImports = {
  regex: "(^|/)repos(/|$)",
  message:
    "repos/ holds read-only reference source (AGENTS.md). Import the library from its package, such as effect or @opentui/core.",
}

const BIGINT_MESSAGE =
  "The global BigInt throws on NaN, Infinity, fractions and malformed strings, which DevTools wire values can be. Convert with BigInt.fromNumber or BigInt.fromString from effect, which return an Option."

const tagProperty = {
  property: "_tag",
  message:
    "Do not read `_tag`. Match on tagged values with Match.tag / Match.tags / $match, assert them in tests with toBeInstanceOf or a tagged constructor, or use Predicate.isTagged.",
}

const effectRunners = [
  "runCallback",
  "runCallbackWith",
  "runFork",
  "runForkWith",
  "runPromise",
  "runPromiseExit",
  "runPromiseExitWith",
  "runPromiseWith",
  "runSync",
  "runSyncExit",
  "runSyncExitWith",
  "runSyncWith",
].map((property) => ({
  object: "Effect",
  property,
  message:
    "Run an Effect only at an edge: BunRuntime.runMain in an entrypoint, a test, or a helper under src/testing. Elsewhere return the Effect to the caller.",
}))

const safeText = (element: string, styled = true) => ({
  element,
  message: `Use ${element === "text" ? "SafeText" : "SafeSpan"} from src/ui/SafeText.tsx${styled ? ", styled with attributes" : ""}: it writes every string through displayText, so app text cannot put control characters on the terminal.`,
})

/**
 * The project's own lint entries. The reference rules are in `tools/oxlint/config.ts`, which an update replaces.
 * Every rule named here needs a fixture in `tools/fence/`, or `bun run fence` fails.
 */
export default defineConfig(
  withReference({
    ignorePatterns: [".grok/**", ".hermes/**", ".vscode/**", "licenses/**"],
    overrides: [
      {
        files: ["src/**/*.{ts,tsx}"],
        jsPlugins: [{ name: "efftui", specifier: efftuiPlugin }],
        rules: {
          "efftui/no-aliased-service-constructor-imports": "error",
          "efftui/no-app-actor-import": "error",
          "efftui/no-manual-effect-run-in-tests": "error",
          "efftui/no-nested-yield": "error",
          "efftui/no-non-ascii-string-raw": "error",
          "efftui/no-private-config-provider-in-tests": "error",
          "efftui/no-raw-text-elements": "error",
          "efftui/no-raw-timers": "error",
          "efftui/tagged-error-message": "error",
          "efftui/view-boundaries": "error",
          "no-restricted-globals": ["error", { name: "BigInt", message: BIGINT_MESSAGE }],
          "no-restricted-imports": ["error", { paths: [testHooks], patterns: [parentImports, reposImports] }],
          "no-restricted-properties": [
            "error",
            tagProperty,
            ...effectRunners,
            { object: "globalThis", property: "BigInt", message: BIGINT_MESSAGE },
            {
              object: "DateTime",
              property: "makeUnsafe",
              message:
                "DateTime.makeUnsafe throws on a time outside the Date range, which DevTools wire times can be. Use DateTime.make, which returns an Option.",
            },
          ],
          // The reference leaves these four off. This code passes them, so they stay on here.
          "import/no-duplicates": ["error", { considerQueryString: true }],
          "oxc/no-map-spread": "error",
          "require-yield": "error",
          "unicorn/consistent-function-scoping": "error",
          // libc's errno getters are named __error (darwin) and __errno_location (glibc); Bun's dlopen binds them by that name (src/server/lock.ts).
          "no-underscore-dangle": ["error", { allow: ["__error", "__errno_location"] }],
          "typescript/consistent-type-assertions": ["error", { assertionStyle: "never" }],
          "typescript/consistent-type-definitions": ["error", "type"],
          // Data.TaggedEnum spells a variant with no fields as {} (src/session/SessionWrites.ts); empty interfaces stay errors.
          "typescript/no-empty-object-type": ["error", { allowObjectTypes: "always" }],
          // DevToolsSchema.Span and SpanEvent are plain-object types that share a name with their Schema (src/tracer/SpanTree.ts).
          "typescript/no-misused-spread": [
            "error",
            { allow: [{ from: "package", name: ["Span", "SpanEvent"], package: "effect" }] },
          ],
        },
      },
      {
        files: ["src/**/*.tsx"],
        rules: {
          "react/forbid-elements": [
            "error",
            {
              forbid: [
                safeText("text", false),
                safeText("span", false),
                ...["b", "strong", "i", "em", "u", "a"].map((element) => safeText(element)),
              ],
            },
          ],
          // A DOM attribute list: OpenTUI's intrinsic elements take renderable props such as flexDirection and fg.
          "react/no-unknown-property": "off",
          // Option.match and Array.match take JSX-returning callbacks under onSome, onEmpty and the like, run them during render and return elements, not component types, so they define no component (src/ui/StatusLine.tsx).
          "react/no-unstable-nested-components": ["error", { propNamePattern: "on*" }],
          // tsconfig.json compiles JSX with the automatic runtime (jsx: react-jsx, jsxImportSource: @opentui/react), so React need not be in scope.
          "react/react-in-jsx-scope": "off",
        },
      },
      {
        // Effect's Context.Service statics use and useSync read as React hooks. These files hold no component.
        files: [
          "src/**/*.test.{ts,tsx}",
          "src/testing/**",
          "src/clients/views/list/machine.ts",
          "src/commands/machine.ts",
          "src/config/AppConfig.ts",
          "src/debug/debuggee.ts",
          "src/debug/panel.ts",
          "src/debug/session.ts",
          "src/debug/views/breakpoints/machine.ts",
          "src/debug/views/fibers/machine.ts",
          "src/debug/views/stack/machine.ts",
          "src/metrics/machine.ts",
          "src/release/git/Git.ts",
          "src/remote/layer.ts",
          "src/serve/serve.ts",
          "src/serve/session.ts",
          "src/server/auth.ts",
          "src/server/events.ts",
          "src/server/origin.ts",
          "src/theme/atoms.ts",
          "src/theme/machine.ts",
          "src/tracer/SpanStore.ts",
          "src/tracer/views/tree/machine.ts",
        ],
        rules: { "react/rules-of-hooks": "off" },
      },
      {
        // tsconfig.json's noImplicitReturns checks return paths with types. This rule counts the `return yield*` of an Effect that never succeeds, which the missingReturnYieldStar diagnostic requires, as a returned value.
        files: [
          "src/app/cli.ts",
          "src/app/remote-render.test.tsx",
          "src/debugger/EffectDebugger.ts",
          "src/demo/program.ts",
          "src/demo/showcase.ts",
          "src/editor/Editor.ts",
          "src/metrics/poller.ts",
          "src/release/Release.ts",
          "src/release/stage.ts",
          "src/remote/completeness.test.ts",
          "src/serve/serve.ts",
          "src/server/ensure.ts",
          "src/server/lock.ts",
          "src/server/record.ts",
          "src/terminal/Terminal.ts",
        ],
        rules: { "typescript/consistent-return": "off" },
      },
      {
        // AGENTS.md: tests sit beside the code they cover, and Layer.mock stubs part of a service because a call to a method the test did not stub dies.
        files: ["src/**/*.test.{ts,tsx}"],
        rules: { "effectrc/no-layer-mock": "off", "effectrc/no-test-code-in-src": "off" },
      },
      {
        // AGENTS.md: helpers that tests of several directories share live under src/testing and src/release/testing.
        files: ["src/testing/**", "src/release/testing/**"],
        rules: { "effectrc/no-test-code-in-src": "off" },
      },
      {
        // testEffect(layer) is the form AGENTS.md gives every test.
        files: ["src/testing/effect-test.ts"],
        rules: { "effectrc/no-service-parameters": "off" },
      },
      {
        // AGENTS.md: a test passes its time budget as an argument, because the runner owns the timeout. Retries stay banned.
        files: ["src/**/*.test.{ts,tsx}", "src/testing/**"],
        rules: { "effectrc/no-flake-masking": ["error", { check: "retry" }] },
      },
      {
        // These print what they measured: render tests their captured frames, the budget measure its report.
        files: [
          "src/app/remote-render.test.tsx",
          "src/app/session-link-render.test.tsx",
          "src/testing/remote-budget.measure.ts",
        ],
        rules: { "no-console": "off" },
      },
      {
        // Tests and src/testing build BigInt and DateTime.makeUnsafe values from numbers and times they make, never from wire values, and AGENTS.md has tests run Effects through src/testing helpers (efftui/no-manual-effect-run-in-tests guards the test files).
        files: ["src/**/*.test.{ts,tsx}", "src/testing/**"],
        rules: {
          "no-restricted-globals": "off",
          "no-restricted-properties": ["error", tagProperty],
        },
      },
      {
        files: ["src/**/*.test.{ts,tsx}", "src/testing/session-cleanup.ts"],
        rules: {
          "no-restricted-imports": ["error", { patterns: [parentImports, reposImports] }],
        },
      },
      {
        files: ["src/debugger/fixtures/*-program.ts", "src/demo/debuggee.ts", "src/testing/run-fixture.ts"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              paths: [testHooks],
              patterns: [
                reposImports,
                {
                  regex: "^@efftui/",
                  message:
                    "Node runs this program directly and does not read tsconfig paths, so an @efftui/ import fails to resolve. Import with a relative path.",
                },
              ],
            },
          ],
        },
      },
      {
        files: ["src/testing/cpu-calibration.ts"],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              paths: [testHooks],
              patterns: [
                parentImports,
                reposImports,
                {
                  regex: "^([^e]|e[^f]|ef[^f]|eff[^e]|effe[^c]|effec[^t]|effect[^/])",
                  message:
                    "The CPU guard divides by this calibration workload, so app code here would slow the baseline with the app and hide the regression. Import only effect.",
                },
              ],
            },
          ],
        },
      },
      {
        // The launcher runs on the user's Node with nothing installed beside it, so it cannot import effect's Predicate or Schema and checks its inputs with typeof.
        files: ["src/release/launcher/**"],
        rules: {
          "effectrc/no-runtime-typeof": "off",
          "effectrc/no-unknown-parameters": "off",
          "no-restricted-imports": [
            "error",
            {
              paths: [testHooks],
              patterns: [
                parentImports,
                reposImports,
                {
                  regex: "^([^n]|n[^o]|no[^d]|nod[^e]|node[^:])",
                  message:
                    "The launcher runs on the user's Node with nothing installed beside it. Import only node: built-ins.",
                },
              ],
            },
          ],
        },
      },
      {
        // The debugger tests attach the inspector to these programs, which pause at their debugger statement. The demo's Debug section shows the same pause.
        files: ["src/debugger/fixtures/*-program.ts", "src/demo/debuggee.ts"],
        rules: { "no-debugger": "off" },
      },
      {
        // A fixture program ends when its parent closes stdin. An attached inspector keeps Bun running, so only an explicit exit ends it then.
        files: ["src/testing/run-fixture.ts"],
        rules: { "unicorn/no-process-exit": "off" },
      },
      {
        // These rows hold `·` beside a backslash. Bun before 1.5 escapes non-ASCII text in a String.raw template, so String.raw would change them there (efftui/no-non-ascii-string-raw).
        files: ["src/metrics/panes.test.ts", "src/metrics/views/charts/charts-app.test.tsx"],
        rules: { "unicorn/prefer-string-raw": "off" },
      },
      {
        // One test proves that publish reads the caller's config and not the config its layer was built with, so that provider has to stay private.
        files: ["src/release/publish.test.ts"],
        rules: { "efftui/no-private-config-provider-in-tests": "off" },
      },
    ],
  }),
)
