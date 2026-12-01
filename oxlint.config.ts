import cloudflare from "@cloudflare/oxlint-config"
import effectRecommended from "@effect/tsgo/oxlint-presets/recommended.json" with { type: "json" }
import { Array, pipe, Schema } from "effect"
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
    ...pipe(effectRecommended.rules, Schema.decodeUnknownSync(PresetRules)),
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
    "effecttsgo/schema-class-missing-brand": "off",
    "efftui/no-app-actor-import": "error",
    "efftui/no-manual-effect-run-in-tests": "error",
    "efftui/no-nested-yield": "error",
    "efftui/no-private-config-provider-in-tests": "error",
    "efftui/tagged-error-message": "error",
    "efftui/view-boundaries": "error",
    // Modules are imported as namespaces (SpanTree.make), the shape anti-slop-effect/no-service-constructor-imports asks for.
    "import-x/no-namespace": "off",
    "no-nested-ternary": "error",
    // A DOM attribute list: OpenTUI's intrinsic elements take renderable props such as flexDirection and fg.
    "react/no-unknown-property": "off",
    "typescript/consistent-type-definitions": ["error", "type"],
    // DevToolsSchema.Span and SpanEvent are plain-object interfaces that share a name with their Schema (src/tracer/SpanTree.ts:136).
    "typescript/no-misused-spread": [
      "error",
      { allow: [{ from: "package", name: ["Span", "SpanEvent"], package: "effect" }] }
    ],
    // Data.TaggedEnum spells a variant with no fields as {} (src/session/SessionWrites.ts:26); empty interfaces stay errors.
    "typescript/no-empty-object-type": ["error", { allowObjectTypes: "always" }],
    // 68 sites, 56 of them test helpers inside a test body; more hand edits than this change takes on.
    "unicorn/consistent-function-scoping": "warn",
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
    "no-restricted-imports": ["error", { paths: [queueImports, testHooks], patterns: [parentImports] }],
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
      // Effect's Context.Service statics use and useSync read as React hooks (src/tracer/SpanStore.ts:53).
      files: ["**/*.ts", "**/*.test.tsx"],
      excludeFiles: ["**/src/keymap/hooks.ts", "**/src/ui/use-theme.ts"],
      rules: { "react/rules-of-hooks": "off" }
    },
    {
      // Bun 1.4.2 escapes non-ASCII in a String.raw template (`·` reads `\u00B7`), and these expected rows start with ·.
      files: ["**/src/metrics/panes.test.ts", "**/src/metrics/views/charts/charts-app.test.tsx"],
      rules: { "unicorn/prefer-string-raw": "off" }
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
      files: ["src/ui/SafeText.tsx"],
      rules: { "react/forbid-elements": "off" }
    },
    {
      files: ["**/*.test.ts", "**/*.test.tsx", "**/src/testing/**"],
      rules: {
        "no-restricted-globals": "off",
        "no-restricted-properties": ["error", ...queueProperties]
      }
    },
    {
      files: ["**/*.test.ts", "**/*.test.tsx", "**/src/testing/session-cleanup.ts"],
      rules: {
        "no-restricted-imports": ["error", { paths: [queueImports], patterns: [parentImports] }]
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
