import cloudflare from "@cloudflare/oxlint-config"
import effectRecommended from "@effect/tsgo/oxlint-presets/recommended.json" with { type: "json" }
import { Array, pipe, Record, Schema } from "effect"
import { defineConfig } from "oxlint"

import rawTimers from "./tools/oxlint/raw-timers.json" with { type: "json" }

const PresetRules = Schema.Record(Schema.String, Schema.Literals(["off", "warn", "error"]))

const QUEUE_SPINS =
  "at full CPU in effect 4.0.0-rc.118 while fewer items are queued. Take items one at a time with Queue.take (Effect.replicateEffect)."

const queueImports = {
  name: "effect/Queue",
  importNames: ["takeN", "takeBetween"],
  message: `Queue.takeN and Queue.takeBetween spin ${QUEUE_SPINS}`
}

const testHooks = {
  name: "bun:test",
  importNames: ["afterAll", "afterEach", "beforeAll", "beforeEach"],
  message:
    "Register bun:test lifecycle hooks in the test file that needs them, or in the bunfig preload (src/testing/session-cleanup.ts). A hook in a shared module runs for every test file that imports it."
}

const parentImports = {
  regex: "^\\.\\./",
  message:
    "Import across directories through @efftui/<path from src>, for example @efftui/testing/effect-test.ts. Use ./ for the same directory or below."
}

const reposImports = {
  regex: "(^|/)repos(/|$)",
  message:
    "repos/ holds read-only reference source (AGENTS.md). Import the library from its package, such as effect or @opentui/core."
}

const BIGINT_MESSAGE =
  "The global BigInt throws on NaN, Infinity, fractions and malformed strings, which DevTools wire values can be. Convert with BigInt.fromNumber or BigInt.fromString from effect, which return an Option."

const queueProperties = [
  { object: "Queue", property: "takeN", message: `Queue.takeN spins ${QUEUE_SPINS}` },
  { object: "Queue", property: "takeBetween", message: `Queue.takeBetween spins ${QUEUE_SPINS}` },
  {
    property: "_tag",
    message:
      "Do not read `_tag`. Match on tagged values with Match.tag / Match.tags / $match, assert them in tests with toBeInstanceOf or a tagged constructor, or use Predicate.isTagged."
  }
]

const effectRunners = Array.map(
  [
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
    "runSyncWith"
  ],
  (property) => ({
    object: "Effect",
    property,
    message:
      "Run an Effect only at an edge: BunRuntime.runMain in an entrypoint, a test, or a helper under src/testing. Elsewhere return the Effect to the caller."
  })
)

const safeText = (element: string, styled = true) => ({
  element,
  message: `Use ${element === "text" ? "SafeText" : "SafeSpan"} from src/ui/SafeText.tsx${styled ? ", styled with attributes" : ""}: it writes every string through displayText, so app text cannot put control characters on the terminal.`
})

export default defineConfig({
  ...cloudflare,
  categories: { correctness: "error", perf: "error", suspicious: "error" },
  ignorePatterns: [
    ...(cloudflare.ignorePatterns ?? []),
    "**/*.tsbuildinfo",
    "**/build",
    "**/dist",
    ".agents/**",
    ".claude/**",
    ".grok/**",
    ".hermes/**",
    ".pi/**",
    ".vscode/**",
    "repos/**",
    "tools/oxlint/anti-slop/**"
  ],
  jsPlugins: [
    ...(cloudflare.jsPlugins ?? []),
    { name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
    { name: "anti-slop-effect", specifier: "./tools/oxlint/anti-slop/effect/index.ts" },
    { name: "efftui", specifier: "./tools/oxlint/efftui/index.ts" }
  ],
  options: { ...cloudflare.options, ...effectRecommended.options },
  plugins: [...(cloudflare.plugins ?? []), "effecttsgo"],
  rules: {
    ...cloudflare.rules,
    ...pipe(
      effectRecommended.rules,
      Schema.decodeUnknownSync(PresetRules),
      Record.map((level) => (level === "warn" ? "error" : level))
    ),
    ...pipe(rawTimers.rules, Schema.decodeUnknownSync(PresetRules)),
    "anti-slop-effect/no-manual-effect-error-tag": "error",
    "anti-slop-effect/no-manual-tag-comparison": "error",
    "anti-slop-effect/no-manual-tagged-construction": "error",
    "anti-slop-effect/no-service-constructor-imports": "error",
    "anti-slop-effect/prefer-effect-match": "error",
    "anti-slop/no-module-mocking": "error",
    "anti-slop/no-runtime-typeof": "error",
    "anti-slop/no-shape-in-symbol-names": "error",
    "anti-slop/no-unknown-parameters": "error",
    "anti-slop/require-readable-spacing": "error",
    "anti-slop/require-safety-comment-for-type-assertion": "error",
    "effecttsgo/effect-fn-opportunity": "error",
    "effecttsgo/error-payload-shadows-name": "error",
    "effecttsgo/flat-map-conditional-to-filter-or-fail": "error",
    "effecttsgo/flat-map-map-to-zip-with": "error",
    "effecttsgo/map-some-to-as-some": "error",
    "effecttsgo/multiple-catch-tag": "error",
    "effecttsgo/multiple-effect-provide": "error",
    "effecttsgo/prefer-typed-schema-decoder": "error",
    "effecttsgo/schema-class-missing-brand": "error",
    "effecttsgo/schema-number": "error",
    // The owner's decision: efftui is built on Effect modules and packages still marked unstable (http, cli, process, devtools, the Bun platform layers and more), so this reports every use of them.
    "effecttsgo/unstable-api-usage": "off",
    "efftui/no-app-actor-import": "error",
    "efftui/no-manual-effect-run-in-tests": "error",
    "efftui/no-nested-yield": "error",
    "efftui/no-non-ascii-string-raw": "error",
    "efftui/no-private-config-provider-in-tests": "error",
    "efftui/tagged-error-message": "error",
    "efftui/view-boundaries": "error",
    // Local modules are imported as namespaces (import * as SpanTree), the way effect exposes its own modules.
    "import-x/no-namespace": "off",
    "no-nested-ternary": "error",
    // libc's errno getters are named __error (darwin) and __errno_location (glibc); Bun's dlopen binds them by that name (src/server/lock.ts).
    "no-underscore-dangle": ["error", { allow: ["__error", "__errno_location"] }],
    "no-unused-vars": [
      "error",
      {
        argsIgnorePattern: "^_",
        caughtErrorsIgnorePattern: "^_",
        destructuredArrayIgnorePattern: "^_",
        varsIgnorePattern: "^_"
      }
    ],
    // A DOM attribute list: OpenTUI's intrinsic elements take renderable props such as flexDirection and fg.
    "react/no-unknown-property": "off",
    // Option.match and Array.match take JSX-returning callbacks under onSome, onEmpty and the like, run them during render and return elements, not component types, so they define no component (src/ui/StatusLine.tsx).
    "react/no-unstable-nested-components": ["error", { propNamePattern: "on*" }],
    // tsconfig.json compiles JSX with the automatic runtime (jsx: react-jsx, jsxImportSource: @opentui/react), so React need not be in scope.
    "react/react-in-jsx-scope": "off",
    // tsconfig.json's noImplicitReturns checks return paths with types; this rule counts the `return yield*` of an Effect that never succeeds, which effecttsgo/missing-return-yield-star requires and narrowing needs (src/remote/completeness.test.ts), as a returned value.
    "typescript/consistent-return": "off",
    "typescript/consistent-type-assertions": ["error", { assertionStyle: "never" }],
    "typescript/consistent-type-definitions": ["error", "type"],
    // DevToolsSchema.Span and SpanEvent are plain-object types that share a name with their Schema (src/tracer/SpanTree.ts).
    "typescript/no-misused-spread": [
      "error",
      { allow: [{ from: "package", name: ["Span", "SpanEvent"], package: "effect" }] }
    ],
    // Data.TaggedEnum spells a variant with no fields as {} (src/session/SessionWrites.ts); empty interfaces stay errors.
    "typescript/no-empty-object-type": ["error", { allowObjectTypes: "always" }],
    "react/forbid-elements": [
      "error",
      {
        forbid: [
          safeText("text", false),
          safeText("span", false),
          ...Array.map(["b", "strong", "i", "em", "u", "a"], (element) => safeText(element))
        ]
      }
    ],
    "no-restricted-globals": ["error", { name: "BigInt", message: BIGINT_MESSAGE }],
    "no-restricted-imports": ["error", { paths: [queueImports, testHooks], patterns: [parentImports, reposImports] }],
    "no-restricted-properties": [
      "error",
      ...queueProperties,
      ...effectRunners,
      { object: "globalThis", property: "BigInt", message: BIGINT_MESSAGE },
      {
        object: "DateTime",
        property: "makeUnsafe",
        message:
          "DateTime.makeUnsafe throws on a time outside the Date range, which DevTools wire times can be. Use DateTime.make, which returns an Option."
      }
    ]
  },
  overrides: [
    ...(cloudflare.overrides ?? []),
    {
      // Effect's Context.Service statics use and useSync read as React hooks (src/tracer/SpanStore.ts).
      files: ["**/*.ts", "**/*.test.tsx"],
      excludeFiles: ["**/src/keymap/hooks.ts", "**/src/ui/use-theme.ts"],
      rules: { "react/rules-of-hooks": "off" }
    },
    {
      // These print what they measured: render tests their captured frames, the budget measure its report.
      files: [
        "**/src/app/remote-render.test.tsx",
        "**/src/app/session-link-render.test.tsx",
        "**/src/testing/remote-budget.measure.ts"
      ],
      rules: { "no-console": "off" }
    },
    {
      // Each test and src/testing measure, with the src/testing helpers it calls, composes its program from values it makes (ports, temp dirs, fakes) and is that program's entry point, where the rule says to disable it. The Effect maintainers provide a Layer onto a test body the same way and ship the rule off (@effect/vitest README, Effect-TS/tsgo docs/rules/strict-effect-provide.md).
      files: ["**/*.test.ts", "**/*.test.tsx", "**/src/testing/**"],
      rules: { "effecttsgo/strict-effect-provide": "off" }
    },
    {
      // Tests and src/testing build BigInt and DateTime.makeUnsafe values from numbers and times they make, never from wire values, and AGENTS.md has tests run Effects through src/testing helpers (efftui/no-manual-effect-run-in-tests guards the test files).
      files: ["**/*.test.ts", "**/*.test.tsx", "**/src/testing/**"],
      rules: {
        "no-restricted-globals": "off",
        "no-restricted-properties": ["error", ...queueProperties]
      }
    },
    {
      files: ["**/*.test.ts", "**/*.test.tsx", "**/src/testing/session-cleanup.ts"],
      rules: {
        "no-restricted-imports": ["error", { paths: [queueImports], patterns: [parentImports, reposImports] }]
      }
    },
    {
      files: ["**/src/debugger/fixtures/*-program.ts", "**/src/demo/debuggee.ts", "**/src/testing/run-fixture.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            paths: [queueImports, testHooks],
            patterns: [
              reposImports,
              {
                regex: "^@efftui/",
                message:
                  "Node runs this program directly and does not read tsconfig paths, so an @efftui/ import fails to resolve. Import with a relative path."
              }
            ]
          }
        ]
      }
    },
    {
      files: ["**/src/testing/cpu-calibration.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            paths: [queueImports, testHooks],
            patterns: [
              parentImports,
              reposImports,
              {
                regex: "^([^e]|e[^f]|ef[^f]|eff[^e]|effe[^c]|effec[^t]|effect[^/])",
                message:
                  "The CPU guard divides by this calibration workload, so app code here would slow the baseline with the app and hide the regression. Import only effect."
              }
            ]
          }
        ]
      }
    },
    {
      // The launcher runs on the user's Node with nothing installed beside it, so it cannot import effect's Predicate or Schema and checks its inputs with typeof.
      files: ["**/src/release/launcher/**"],
      rules: {
        "anti-slop/no-runtime-typeof": "off",
        "anti-slop/no-unknown-parameters": "off",
        "no-restricted-imports": [
          "error",
          {
            paths: [queueImports, testHooks],
            patterns: [
              parentImports,
              reposImports,
              {
                regex: "^([^n]|n[^o]|no[^d]|nod[^e]|node[^:])",
                message:
                  "The launcher runs on the user's Node with nothing installed beside it. Import only node: built-ins."
              }
            ]
          }
        ]
      }
    }
  ]
})
