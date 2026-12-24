import { BunServices } from "@effect/platform-bun"
import { describe, expect } from "bun:test"
import { Array, Effect, FileSystem, Option, Path, Predicate, Record, Schema, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

import { testEffect } from "./testing/effect-test.ts"

const it = testEffect(BunServices.layer)

const OxlintReport = Schema.fromJsonString(
  Schema.Struct({
    diagnostics: Schema.Array(
      Schema.Struct({
        message: Schema.String,
        filename: Schema.String,
        code: Schema.String,
        labels: Schema.Array(Schema.Struct({ span: Schema.Struct({ line: Schema.Int }) }))
      })
    )
  })
)

const presetRulesTheFixturesBreak = Array.flatMap(
  [
    "effecttsgo/schema-class-missing-brand",
    "eslint/no-underscore-dangle",
    "import/consistent-type-specifier-style",
    "import/namespace",
    "import/no-duplicates",
    "import/no-unassigned-import",
    "typescript/consistent-type-imports",
    "typescript/no-import-type-side-effects",
    "typescript/no-require-imports",
    "typescript/no-unsafe-assignment",
    "typescript/no-unsafe-call",
    "typescript/no-unsafe-return",
    "unicorn/no-array-sort",
    "unicorn/prefer-native-coercion-functions",
    "unicorn/prefer-node-protocol"
  ],
  (rule) => ["-A", rule]
)

/** `oxlint.config.ts` without its type check, because the fixtures import modules that do not exist. */
const fixtureConfig = (repoRoot: string) => `import config from "${repoRoot}/oxlint.config.ts"

export default { ...config, options: { ...config.options, typeCheck: false } }
`

const lint = Effect.fnUntraced(function* (
  files: Record.ReadonlyRecord<string, string>,
  config = "oxlint.config.ts",
  flags: ReadonlyArray<string> = []
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const repoRoot = path.resolve(import.meta.dirname, "..")
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "lint-policy-" })

  yield* fs.symlink(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"))
  yield* fs.symlink(path.join(repoRoot, "tools"), path.join(dir, "tools"))
  yield* fs.writeFileString(path.join(dir, "oxlint.config.ts"), fixtureConfig(repoRoot))
  yield* fs.writeFileString(
    path.join(dir, "tsconfig.json"),
    `{ "extends": "${path.join(repoRoot, "tsconfig.json")}", "include": ["./**/*.ts", "./**/*.tsx"] }`
  )
  yield* Effect.forEach(
    Record.toEntries(files),
    ([file, source]) =>
      fs
        .makeDirectory(path.dirname(path.join(dir, file)), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(path.join(dir, file), source))),
    { discard: true }
  )

  const oxlint = yield* spawner.spawn(
    ChildProcess.make(
      path.join(repoRoot, "node_modules", ".bin", "oxlint"),
      ["-c", config, ...presetRulesTheFixturesBreak, ...flags, "-f", "json", ...Record.keys(files)],
      { cwd: dir }
    )
  )

  const output = yield* oxlint.stdout.pipe(Stream.decodeText(), Stream.mkString)
  const exitCode = yield* oxlint.exitCode
  const report = yield* Schema.decodeEffect(OxlintReport)(output)

  return {
    exitCode,
    reported: report.diagnostics.flatMap((diagnostic) =>
      diagnostic.labels.map((label) => ({
        file: diagnostic.filename,
        rule: `${diagnostic.code}:${label.span.line}`,
        line: label.span.line,
        message: diagnostic.message
      }))
    )
  }
}, Effect.scoped)

const lintFiles = (files: Record.ReadonlyRecord<string, string>) =>
  Effect.map(lint(files), ({ exitCode, reported }) => ({
    exitCode,
    reported: reported.map(({ file, rule }) => `${file} ${rule}`).toSorted()
  }))

const lintTimers = (files: Record.ReadonlyRecord<string, string>) =>
  Effect.map(lint(files, "tools/oxlint/raw-timers.json", ["-A", "all"]), ({ exitCode, reported }) => ({
    exitCode,
    reported: reported.map(({ file, rule }) => `${file} ${rule}`).toSorted()
  }))

const lintPolicy = (source: string, file = "policy.ts") =>
  Effect.map(lint({ [file]: source }), ({ exitCode, reported }) => ({
    exitCode,
    reported: reported.map(({ rule }) => rule).toSorted()
  }))

const boundaryMessages = {
  otherView: "A view reads another view's fact through its section",
  wiringFromView: "Every `<section>/wiring.ts` imports its section's views",
  viewFromDomain: "Only `<section>/wiring.ts`, `src/app`",
  foreignViews: "A section's wiring connects its own views only"
}

const boundaryOf = (message: string) =>
  Array.findFirst(Record.toEntries(boundaryMessages), ([, opening]) => message.startsWith(opening)).pipe(
    Option.match({ onNone: () => message, onSome: ([id]) => id })
  )

const lintBoundaries = (files: Record.ReadonlyRecord<string, string>) =>
  Effect.map(lint(files), ({ exitCode, reported }) => ({
    exitCode,
    reported: reported.map(({ file, line, message }) => `${file}:${line} ${boundaryOf(message)}`).toSorted()
  }))

const rejected = ChildProcessSpawner.ExitCode(1)

const RestrictedEntry = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  object: Schema.optionalKey(Schema.String),
  property: Schema.optionalKey(Schema.String),
  group: Schema.optionalKey(Schema.Array(Schema.String)),
  regex: Schema.optionalKey(Schema.String),
  importNames: Schema.optionalKey(Schema.Array(Schema.String)),
  message: Schema.optionalKey(Schema.String)
})

const RestrictedOption = Schema.Struct({
  ...RestrictedEntry.fields,
  paths: Schema.optionalKey(Schema.Array(RestrictedEntry)),
  patterns: Schema.optionalKey(Schema.Array(RestrictedEntry))
})

const RuleSetting = Schema.Union([
  Schema.String,
  Schema.Tuple([Schema.String, Schema.String]),
  Schema.TupleWithRest(Schema.Tuple([Schema.String]), [RestrictedOption])
])

const Rules = Schema.Record(Schema.String, RuleSetting)

const OxlintConfig = Schema.fromJsonString(
  Schema.Struct({
    rules: Rules,
    overrides: Schema.Array(Schema.Struct({ files: Schema.Array(Schema.String), rules: Rules }))
  })
)

type RestrictedEntry = typeof RestrictedEntry.Type

const entriesOf = (setting: typeof RuleSetting.Type): ReadonlyArray<RestrictedEntry> => {
  if (Predicate.isString(setting)) {
    return []
  }

  const [, ...options] = setting

  return options.flatMap((option) => {
    if (Predicate.isString(option)) {
      return []
    }

    const { paths, patterns, ...entry } = option

    return paths === undefined && patterns === undefined ? [entry] : Array.appendAll(paths ?? [], patterns ?? [])
  })
}

const targetOf = (entry: RestrictedEntry) =>
  entry.name ??
  entry.regex ??
  entry.group?.join(" ") ??
  [entry.object, entry.property].filter(Predicate.isNotUndefined).join(".")

const labelOf = (entry: RestrictedEntry) =>
  entry.importNames === undefined ? targetOf(entry) : `${targetOf(entry)} { ${entry.importNames.join(", ")} }`

const restrictedRuleOverrides = Effect.gen(function* () {
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const repoRoot = path.resolve(import.meta.dirname, "..")

  const oxlint = yield* spawner.spawn(
    ChildProcess.make(path.join(repoRoot, "node_modules", ".bin", "oxlint"), ["--print-config"], { cwd: repoRoot })
  )

  const config = yield* oxlint.stdout.pipe(
    Stream.decodeText(),
    Stream.mkString,
    Effect.flatMap(Schema.decodeEffect(OxlintConfig))
  )

  const redefinitions = config.overrides.flatMap(({ files, rules }) =>
    Record.toEntries(rules)
      .filter(([rule]) => rule.startsWith("no-restricted-"))
      .map(([rule, setting]) => ({ files, rule, setting }))
  )

  return redefinitions.map(({ files, rule, setting }) => {
    const base = entriesOf(config.rules[rule] ?? "off")
    const redefined = entriesOf(setting)

    return {
      files,
      rule,
      allows: Array.difference(base, redefined).map(labelOf),
      adds: Array.difference(redefined, base).map(labelOf)
    }
  })
}).pipe(Effect.scoped)

const effectGenWrappers = `import { Context, Effect, Layer } from "effect"

class Clients extends Context.Service<Clients, { readonly add: (name: string) => Effect.Effect<void> }>()("policy/Clients") {}

export const wrapper = (n: number) =>
  Effect.gen(function* () {
    yield* Effect.log(n)

    return n
  })

export const spanWrapper = (n: number) =>
  Effect.gen(function* () {
    yield* Effect.log(n)

    return n
  }).pipe(Effect.withSpan("spanWrapper"))

export const inlineCallback = Effect.forEach([1, 2], (n) =>
  Effect.gen(function* () {
    yield* Effect.log(n)

    return n
  })
)

export const ClientsStub = Layer.succeed(Clients, Clients.of({ add: () => Effect.void }))
`

const nonAsciiRaw = `export const middleDot = String.raw\`· C bell\`

export const throughGlobalThis = globalThis.String.raw\`route=/a ·\`

export const asciiOnly = String.raw\`#\\[path\\]\`

export const plainTemplate = \`· C bell\`
`

const nestedYields = `import { Context, Effect } from "effect"

class Greeter extends Context.Service<Greeter, { readonly greet: (name: string) => Effect.Effect<string> }>()("policy/Greeter") {}

export const methodOnYieldedService = Effect.gen(function* () {
  return yield* (yield* Greeter).greet("ada")
})

export const yieldInsideArgument = Effect.gen(function* () {
  return yield* Effect.succeed(yield* Greeter)
})

export const boundService = Effect.gen(function* () {
  const greeter = yield* Greeter

  return yield* greeter.greet("ada")
})

export const yieldInsideNestedGenerator = Effect.gen(function* () {
  const greetings = yield* Effect.forEach(["ada"], (name) =>
    Effect.gen(function* () {
      const greeter = yield* Greeter

      return yield* greeter.greet(name)
    })
  )

  yield* Effect.log(greetings)

  return greetings
})
`

const taggedErrors = `import { Data, Schema, Schema as Sc } from "effect"
import { TaggedError as DataTaggedError } from "effect/Data"
import * as S from "effect/Schema"
import { TaggedError } from "effect/Schema"

export class Silent extends Schema.TaggedError<Silent>()("Policy.Silent", { id: Schema.Int }) {}

export class MessageField extends Schema.TaggedError<MessageField>()("Policy.MessageField", {
  message: Schema.String
}) {}

export class MessageGetter extends Schema.TaggedError<MessageGetter>()("Policy.MessageGetter", { id: Schema.Int }) {
  override get message() {
    return \`Policy #\${this.id} failed\`
  }
}

export class OptionalMessage extends Schema.TaggedError<OptionalMessage>()("Policy.OptionalMessage", {
  message: Schema.Option(Schema.String)
}) {}

export class StaticMessage extends Schema.TaggedError<StaticMessage>()("Policy.StaticMessage", { id: Schema.Int }) {
  static readonly message = "Policy failed"
}

export class MessageMethod extends Schema.TaggedError<MessageMethod>()("Policy.MessageMethod", { id: Schema.Int }) {
  describe() {
    return this.message()
  }

  message() {
    return "Policy failed"
  }
}

export class NamespaceImport extends S.TaggedError<NamespaceImport>()("Policy.NamespaceImport", { id: S.Int }) {}

export class RenamedImport extends Sc.TaggedError<RenamedImport>()("Policy.RenamedImport", { id: Sc.Int }) {}

export class AliasedMessageField extends S.TaggedError<AliasedMessageField>()("Policy.AliasedMessageField", {
  message: S.NonEmptyString
}) {}

export const Anonymous = class extends Schema.TaggedError<{ readonly id: number }>()("Policy.Anonymous", {
  id: Schema.Int
}) {}

const failureFields = { message: Schema.String }

export class FieldsVariable extends Schema.TaggedError<FieldsVariable>()("Policy.FieldsVariable", failureFields) {}

const silentFields = { id: Schema.Int }

export class SilentFieldsVariable extends Schema.TaggedError<SilentFieldsVariable>()("Policy.Silent", silentFields) {}

export class DataSilent extends Data.TaggedError("Policy.DataSilent")<{ readonly id: number }> {}

export class DataMessage extends Data.TaggedError("Policy.DataMessage")<{ readonly message: string }> {}

export class NotAnError extends Schema.Class<NotAnError>("Policy.NotAnError")({ id: Schema.Int }) {}

export class MessageProperty extends Schema.TaggedError<MessageProperty>()("Policy.MessageProperty", { id: Schema.Int }) {
  override readonly message = "Policy failed"
}

export class NumericMessage extends Schema.TaggedError<NumericMessage>()("Policy.NumericMessage", { id: Schema.Int }) {
  readonly message = 42
}

export class BareImport extends TaggedError<BareImport>()("Policy.BareImport", { id: S.Int }) {}

export class BareImportMessage extends TaggedError<BareImportMessage>()("Policy.BareImportMessage", {
  message: S.String
}) {}

export class DataBareImport extends DataTaggedError("Policy.DataBareImport")<{ readonly id: number }> {}

export class DataOptionalMessage extends Data.TaggedError("Policy.DataOptionalMessage")<{ readonly message?: string }> {}
`

const ternaries = `export const sign = (n: number) => (n > 0 ? "positive" : n < 0 ? "negative" : "zero")

export const onOff = (on: boolean) => (on ? "on" : "off")
`

const queueTakes = `import { Effect, Queue } from "effect"
import { takeBetween, takeN } from "effect/Queue"
import * as Queues from "effect/Queue"

export const takeThree = (queue: Queue.Queue<number>) => Queue.takeN(queue, 3)

export const takeUpToThree = (queue: Queue.Queue<number>) => Queue.takeBetween(queue, 1, 3)

export const takeThreeOneByOne = (queue: Queue.Queue<number>) => Effect.replicateEffect(Queue.take(queue), 3)

const pages = { takeN: (count: number) => count }

export const firstPages = pages.takeN(3)

export const takeTwo = (queue: Queue.Queue<number>) => takeN(queue, 2)

export const takeUpToTwo = (queue: Queue.Queue<number>) => takeBetween(queue, 1, 2)

export const takeOne = (queue: Queues.Queue<number>) => Queues.take(queue)
`

const tagReads = `import { expect } from "bun:test"
import { Option, Schema } from "effect"

export const tagOf = (value: Option.Option<number>) => value._tag

export const expectNone = (value: Option.Option<number>) => expect(value._tag).toBe("None")

export const expectNoneByGuard = (value: Option.Option<number>) => expect(Option.isNone(value)).toBe(true)

export const Placeholder = Schema.Struct({ _tag: Schema.tag("Placeholder") })
`

const defaultPluginRules = `export const byKey = (keys: ReadonlyArray<string>) =>
  keys.reduce((accumulated, key) => ({ ...accumulated, [key]: key }), {})

export const sorted = [3, 1, 2].sort()

export const impossible = (n: number) => n > 10 && n < 5

export const copied = [...[1, 2, 3]]
`

const appActorImports = `import { appActor, focusAtom } from "@efftui/app/atoms.ts"
import { appActor as compiled } from "@efftui/app/atoms.js"
import { appActor as fromRoot } from "@efftui/atoms.ts"
import { appActor as sibling } from "./atoms"
import * as Atoms from "@efftui/app/atoms.ts"
import { modeAtom } from "@efftui/app/atoms.ts"
import { clientsAtom } from "@efftui/clients/atoms.ts"

export { appActor as actor } from "@efftui/app/atoms.ts"

export * from "@efftui/app/atoms.ts"

export const lazyAtoms = () => import("@efftui/app/atoms.ts")

export const lazyRegister = () => import("@efftui/keymap/register.ts")

export const requiredAtoms = () => require("@efftui/app/atoms.ts")

export const requiredRegister = () => require("@efftui/keymap/register.ts")

export const atoms = [appActor, focusAtom, compiled, fromRoot, sibling, Atoms, modeAtom, clientsAtom]
`

const appActorInMount = `import { appActor } from "./atoms.ts"

export const actor = appActor
`

const viewImportsAnotherView = `import { waterfall } from "@efftui/tracer/views/waterfall/machine.ts"
import type { Window } from "@efftui/tracer/views/waterfall/pane.ts"
import { flamePane } from "./pane.ts"
import { views } from "@efftui/app/views.ts"

export { heatmap } from "@efftui/tracer/views/heatmap/machine.ts"

export const lazy = () => import("@efftui/tracer/views/tree/machine.ts")

export const lazyTemplate = () => import(\`@efftui/tracer/views/tree/pane.ts\`)

export const required = () => require("@efftui/tracer/views/operations/machine.ts")

export const lazyOwn = () => import("./pane.ts")

export type Shown = Window

export const used = [waterfall, flamePane, views]
`

const viewReExportsAnotherView = `export * from "@efftui/tracer/views/waterfall/pane.ts"
`

const viewOfAnotherSection = `import { tracer } from "@efftui/tracer/views/tree/atoms.ts"

export const used = [tracer]
`

const viewImportsItsSection = `import { wiring } from "@efftui/metrics/wiring.ts"
import { tracerWiring } from "@efftui/tracer/wiring.ts"
import { facts } from "@efftui/metrics/facts.ts"
import { metrics } from "@efftui/metrics/atoms.ts"
import { treePane } from "./pane.ts"
import { detailsLines } from "@efftui/ui/details.ts"
import { scrollTopFor } from "@efftui/app/scroll.ts"
import { views } from "@efftui/app/views.ts"

export const used = [wiring, tracerWiring, facts, metrics, treePane, detailsLines, scrollTopFor, views]
`

const importsWirings = `import { wiring } from "@efftui/metrics/wiring.ts"
import { tracerWiring } from "@efftui/tracer/wiring.ts"

export const used = [wiring, tracerWiring]
`

const importsWiringSpellings = `import { wiring } from "@efftui/metrics/wiring.js"
import { bare } from "@efftui/metrics/wiring"
import { tracerWiring } from "@efftui/tracer/wiring.js"
import { tracerBare } from "@efftui/tracer/wiring"
import { channels } from "@efftui/tracer/wirings.ts"

export const used = [wiring, bare, tracerWiring, tracerBare, channels]
`

const sectionImportsItsWiringSpellings = `import { wiring } from "./wiring.js"
import { bare } from "./wiring"

export const used = [wiring, bare]
`

const viewImportsViewSpellings = `import { waterfall } from "@efftui/tracer/views/waterfall/machine.js"
import { tree } from "@efftui/tracer/views/tree/machine"
import { flamePane } from "./pane.js"
import { flameAtoms } from "./atoms"

export const used = [waterfall, tree, flamePane, flameAtoms]
`

const importsTreeViewAtoms = `import { tracer } from "@efftui/tracer/views/tree/atoms.ts"

export const used = [tracer]
`

const sectionImportsItsView = `import { chartsPane } from "@efftui/metrics/views/charts/pane.ts"

export const used = [chartsPane]
`

const sectionWiring = `import { flame } from "./views/flame/atoms.ts"
import { metricsTree } from "@efftui/metrics/views/tree/atoms.ts"

export const used = [flame, metricsTree]
`

const viewTest = `import { tracer } from "./atoms.ts"
import { waterfall } from "@efftui/tracer/views/waterfall/atoms.ts"
import { wiring } from "@efftui/tracer/wiring.ts"

export const used = [tracer, waterfall, wiring]
`

const sectionTest = `import { tracer } from "./views/tree/atoms.ts"
import { waterfall } from "@efftui/tracer/views/waterfall/atoms.ts"
import { wiring } from "./wiring.ts"

export const used = [tracer, waterfall, wiring]
`

const rawText = `import { SafeSpan, SafeText } from "./SafeText.tsx"

export const Raw = ({ name }: { readonly name: string }) => <text>{name}</text>

export const RawSpan = ({ name }: { readonly name: string }) => <SafeText><span>{name}</span></SafeText>

export const Safe = ({ name }: { readonly name: string }) => <SafeText><SafeSpan>{name}</SafeSpan></SafeText>

export const Styled = ({ name }: { readonly name: string }) => (
  <SafeText>
    <b>{name}</b>
    <strong>{name}</strong>
    <i>{name}</i>
    <em>{name}</em>
    <u>{name}</u>
    <a href="https://effect.website">{name}</a>
  </SafeText>
)
`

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
  "runSyncWith"
]

const firstRunnerLine = 4

const effectRuns = `import { Effect, Runtime } from "effect"

export const runners = [
${effectRunners.map((runner) => `  Effect.${runner},`).join("\n")}
  Runtime.makeRunMain
]
`

const manualRuns = `import { expect, test } from "bun:test"
import { Effect, Layer, ManagedRuntime, pipe } from "effect"

const runner = { runPromise: (value: number) => Promise.resolve(value) }

test("runPromise", async () => expect(await Effect.runPromise(Effect.succeed(1))).toBe(1))

test("runSync", () => expect(Effect.runSync(Effect.succeed(1))).toBe(1))

test("runPromiseExit", async () => expect(await Effect.runPromiseExit(Effect.succeed(1))).toBeDefined())

test("runFork", () => expect(Effect.runFork(Effect.never)).toBeDefined())

test("ManagedRuntime.make", () => expect(ManagedRuntime.make(Layer.empty)).toBeDefined())

test("runner passed as a value", async () => expect(await pipe(Effect.succeed(1), Effect.runPromise)).toBe(1))

test("computed runner", () => expect(Effect["runSync"](Effect.succeed(1))).toBe(1))

test("a plain object's runPromise", async () => expect(await runner.runPromise(1)).toBe(1))
`

const aliasedRun = `import { expect, test } from "bun:test"
import { Effect as E } from "effect"

test("aliased Effect", async () => expect(await E.runPromise(E.succeed(1))).toBe(1))

test("aliased Effect, built and not run", () => expect(E.isEffect(E.succeed(1))).toBe(true))
`

const destructuredRun = `import { expect, test } from "bun:test"
import { Effect } from "effect"

const { runPromise, succeed } = Effect

const runner = { runPromise: (value: number) => Promise.resolve(value) }

const { runPromise: runLocal } = runner

test("destructured runner", async () => expect(await runPromise(succeed(1))).toBe(1))

test("a plain object's destructured runPromise", async () => expect(await runLocal(1)).toBe(1))
`

const moduleRuns = `import { expect, test } from "bun:test"
import * as E from "effect/Effect"
import * as Layer from "effect/Layer"
import { make } from "effect/ManagedRuntime"
import { runSync, succeed } from "effect/Effect"

test("namespace import", async () => expect(await E.runPromise(E.succeed(1))).toBe(1))

test("named runner import", () => expect(runSync(succeed(1))).toBe(1))

test("named make import", () => expect(make(Layer.empty)).toBeDefined())
`

const runnerTests = `import { describe, expect, test } from "bun:test"
import { Context, Effect, Layer } from "effect"

import { testEffect } from "@efftui/testing/effect-test.ts"

class Answer extends Context.Service<Answer, { readonly value: number }>()("policy/Answer") {}

const it = testEffect(Layer.succeed(Answer, Answer.of({ value: 42 })))

const runner = { runPromise: (value: number) => Promise.resolve(value), runSync: (value: number) => value }

it.effect("an Effect test", () =>
  Effect.gen(function* () {
    expect(yield* Effect.succeed(1)).toBe(1)
  })
)

it.live("a live test with a layer", () =>
  Effect.gen(function* () {
    const answer = yield* Answer

    expect(answer.value).toBe(42)
  })
)

describe("pure", () => {
  test("a pure function", () => expect(2 * 2).toBe(4))

  test("a non-Effect runPromise", async () => expect(await runner.runPromise(1)).toBe(1))

  test("a non-Effect runSync", () => expect(runner.runSync(1)).toBe(1))
})
`

const runnerHelper = `import { Effect } from "effect"

export const runTest = <A, E>(self: Effect.Effect<A, E>) => Effect.runPromise(Effect.scoped(self))
`

const privateConfigProviders = `import { ConfigProvider, Layer } from "effect"

const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ XDG_STATE_HOME: "/tmp/state" }))

export const inline = Layer.empty.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))))

export const bound = Layer.empty.pipe(Layer.provide(environment))

export const dataFirst = Layer.provide(Layer.empty, environment)

export const inArray = Layer.empty.pipe(Layer.provide([Layer.empty, environment]))

export const computed = Layer.empty.pipe(Layer["provide"](ConfigProvider["layer"](ConfigProvider.fromUnknown({}))))
`

const importedConfigProviders = `import { ConfigProvider as CP, Layer as L } from "effect"
import * as ConfigProviders from "effect/ConfigProvider"
import { layer } from "effect/ConfigProvider"
import * as Layers from "effect/Layer"
import { provide } from "effect/Layer"

export const renamed = L.empty.pipe(L.provide(CP.layer(CP.fromUnknown({}))))

export const namespaces = Layers.empty.pipe(Layers.provide(ConfigProviders.layer(ConfigProviders.fromUnknown({}))))

export const named = Layers.empty.pipe(provide(layer(ConfigProviders.fromUnknown({}))))
`

const mergedConfigProviders = `import { ConfigProvider, Effect, Layer } from "effect"

const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ XDG_STATE_HOME: "/tmp/state" }))

const others = Layer.mergeAll(Layer.empty)

const plain = { provide: <A>(layer: A) => layer }

export const merged = Layer.empty.pipe(Layer.provideMerge(environment))

export const mergedInline = Layer.empty.pipe(Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromUnknown({}))))

export const toTheEffect = Effect.void.pipe(Effect.provide(environment))

export const intoTheProvider = environment.pipe(Layer.provide(others))

export const intoTheProviderDataFirst = Layer.provide(environment, others)

export const notAProvider = Layer.empty.pipe(Layer.provide(others))

export const aPlainProvide = plain.provide(environment)

export const mergedAll = Layer.mergeAll(Layer.empty, environment)
`

const testHooks = `import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test"

afterEach(() => {})

beforeEach(() => {})

afterAll(() => {})

beforeAll(() => {})

test("one", () => expect(1).toBe(1))
`

const bannedInTestsToo = `import { Option, Queue } from "effect"
import { takeBetween } from "effect/Queue"

export const tagOf = (value: Option.Option<number>) => value._tag

export const takeThree = (queue: Queue.Queue<number>) => Queue.takeN(queue, 3)

export const takeUpToThree = (queue: Queue.Queue<number>) => takeBetween(queue, 1, 3)
`

const reposImports = `import { Effect } from "repos/effect/packages/effect/src/Effect.ts"
import { renderer } from "../../repos/opentui/packages/core/src/index.ts"
import { repositories } from "./repos.ts"

export const used = [Effect, renderer, repositories]
`

const parentImports = `import { AppConfig } from "../config/AppConfig.ts"
import type { Theme } from "../../theme.ts"
import "../testing/session-cleanup.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { views } from "./views.ts"

export { surfaces } from "../app/surfaces.ts"

export * from "@efftui/app/scroll.ts"

export const lazyKeymap = () => import("../keymap/register.ts")

export const lazySibling = () => import("./scroll.ts")

export type Palette = Theme

export const used = [AppConfig, testEffect, views]
`

const nodeProgram = `import { Effect } from "effect"

import { runFixture } from "../../testing/run-fixture.ts"
import { InspectorUrl } from "@efftui/debugger/InspectorClient.ts"

export const program = runFixture(Effect.log(InspectorUrl))
`

const launcherImports = `import { spawnSync } from "node:child_process"
import { Effect } from "effect"
import { platformPackageName } from "@efftui/release/targets.ts"
import { semver } from "./semver.ts"
import { join } from "path"

export const used = [spawnSync, Effect, platformPackageName, semver, join]
`

const calibrationImports = `import { Array, Schema } from "effect"
import * as HashMap from "effect/HashMap"
import { cpus } from "node:os"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { served } from "./cpu-guard.measure.ts"
import { gc } from "bun"
import { helper } from "effectful"

export const used = [Array, Schema, HashMap, cpus, SpanTree, served, gc, helper]
`

const serviceConstructorImports = `import { makeSpan } from "effect/Effect"
import { makeClients } from "@efftui/clients/Clients.ts"
import { Clients, make, makeup } from "@efftui/clients/Clients.ts"
import * as Inspector from "@efftui/debugger/InspectorClient.ts"
import { makeTheme } from "./theme.ts"
import { makeScope } from "@efftuiextra/scope"

export const used = [makeSpan, makeClients, Clients, make, makeup, Inspector, makeTheme, makeScope]
`

const effectConversions = `import { BigInt, DateTime } from "effect"

export const nanos = (n: number) => BigInt.fromNumber(n)

export const columns = (n: number) => BigInt.BigInt(n)

export const at = (millis: number) => DateTime.make(millis)

export const atOrThrow = (millis: number) => DateTime.makeUnsafe(millis)
`

const globalConversions = `export const nanos = (n: number) => BigInt(n)

export const allNanos = (ns: ReadonlyArray<number>) => ns.map(BigInt)

export const viaGlobalThis = (n: number) => globalThis.BigInt(n)
`

const rawTimers = `import timers from "node:timers"
import * as allTimers from "timers"
import { setTimeout as wait } from "node:timers/promises"
import { sleep } from "bun"

export const bare = setTimeout(() => undefined, 10_000)

export const repeating = setInterval(() => undefined, 10_000)

export const throughGlobalThis = globalThis.setTimeout(() => undefined, 10_000)

export const throughGlobal = global.setInterval(() => undefined, 10_000)

export const computed = globalThis["setTimeout"]

export const { setInterval: destructured } = globalThis

export const fromDefault = timers.setTimeout(() => undefined, 10_000)

export const fromNamespace = allTimers.setInterval

export const waited = wait(10_000)

export const slept = Bun.sleep(10_000)

export const sleptByName = sleep(10_000)

export const loaded = import("node:timers")

export const read = setTimeout

export const satisfied = (setTimeout satisfies typeof setTimeout)(() => undefined, 10_000)

export const annotated: ReturnType<typeof setTimeout> = setTimeout(() => undefined, 10_000)
`

const timerReExport = `export * from "timers/promises"

export { setInterval } from "node:timers"
`

const timerNeighbours = `import type { TimerOptions } from "node:timers"

const scheduler = { setTimeout: (millis: number) => millis }

const setInterval = (millis: number) => millis

export const method = scheduler.setTimeout(10_000)

export const shadowed = setInterval(10_000)

export const options: TimerOptions = { ref: false }

export const file = Bun.file("policy.txt")

export const scheduled = globalThis.queueMicrotask
`

const timerTypes = {
  "src/remote/timer-type-specifier.ts": `import { type TimerOptions } from "node:timers"

export type Options = TimerOptions
`,
  "src/remote/bun-type-import.ts": `import type { sleep } from "bun"

export type Wait = typeof sleep
`,
  "src/remote/timer-type-export.ts": `export type { TimerOptions } from "node:timers"
`,
  "src/remote/timer-type-export-all.ts": `export type * from "node:timers"
`,
  "src/remote/type-specifiers.ts": `import { type sleep } from "bun"

export { type TimerOptions } from "node:timers"

export type Wait = typeof sleep
`,
  "src/remote/timer-type-queries.ts": `export type Timer = ReturnType<typeof setTimeout>

export let pending: ReturnType<typeof setInterval> | undefined

export type Scheduled = typeof globalThis.setTimeout

export type Sleep = typeof Bun.sleep

export const queued: Array<typeof setTimeout> = []
`
}

const runtimeTypeof = `export const isScheduler = typeof setTimeout === "function"
`

const mixedTimerImports = `import "node:timers"
import { type TimerOptions, setTimeout as wait } from "node:timers"
import { type BunFile, sleep } from "bun"

export { type TimerOptions as Options, setInterval } from "node:timers"

export const options: TimerOptions = { ref: false }

export const waited = wait(() => undefined, 10_000)

export const slept = sleep(10_000)

export type File = BunFile
`

const timerDeclarations = {
  "src/remote/timers-module.d.ts": `declare module "remote-timers" {
  export { setTimeout } from "node:timers"
}
`,
  "src/remote/timers-binding.d.ts": `import { setTimeout } from "node:timers"

export { setTimeout }
`
}

const runtimeNamespace = `export namespace Poll {
  export const timer = setTimeout(() => undefined, 10_000)
}
`

const ambientShadow = `declare const setTimeout: typeof globalThis.setTimeout

export const timer = setTimeout(() => undefined, 10_000)
`

const reportedOnEveryRunnerLine = (file: string, rule: string) =>
  effectRunners.map((_, index) => `${file} ${rule}:${firstRunnerLine + index}`)

describe("lint policy", () => {
  it.live(
    "effect-fn-opportunity reports named Effect.gen wrappers and skips inline callbacks and Layer one-liners",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(effectGenWrappers)

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual(["effecttsgo(effect-fn-opportunity):12", "effecttsgo(effect-fn-opportunity):5"])
      }),
    30_000
  )

  it.live(
    "no-nested-yield reports a yield inside another yield's operand and skips bound services and nested generators",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(nestedYields)

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual(["efftui(no-nested-yield):10", "efftui(no-nested-yield):6"])
      }),
    30_000
  )

  it.live(
    "no-non-ascii-string-raw reports a String.raw template holding non-ASCII text and skips ASCII ones and untagged templates",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(nonAsciiRaw)

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual(["efftui(no-non-ascii-string-raw):1", "efftui(no-non-ascii-string-raw):3"])
      }),
    30_000
  )

  it.live(
    "tagged-error-message reports a Schema or Data tagged error, however imported, without a required string message field, getter or property",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(taggedErrors)

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "efftui(tagged-error-message):18",
          "efftui(tagged-error-message):22",
          "efftui(tagged-error-message):26",
          "efftui(tagged-error-message):36",
          "efftui(tagged-error-message):38",
          "efftui(tagged-error-message):44",
          "efftui(tagged-error-message):54",
          "efftui(tagged-error-message):56",
          "efftui(tagged-error-message):6",
          "efftui(tagged-error-message):66",
          "efftui(tagged-error-message):70",
          "efftui(tagged-error-message):76",
          "efftui(tagged-error-message):78"
        ])
      }),
    30_000
  )

  it.live(
    "no-nested-ternary reports a ternary inside a ternary and keeps a single one",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(ternaries)

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual(["eslint(no-nested-ternary):1"])
      }),
    30_000
  )

  it.live(
    "Queue.takeN and Queue.takeBetween are banned, imported by name too, a namespace import of effect/Queue is rejected outright, and Queue.take or another object's takeN are not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(queueTakes)

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "eslint(no-restricted-imports):2",
          "eslint(no-restricted-imports):2",
          "eslint(no-restricted-imports):3",
          "eslint(no-restricted-properties):5",
          "eslint(no-restricted-properties):7"
        ])
      }),
    30_000
  )

  it.live(
    "reading _tag is reported, in an assertion too, while a _tag key in a schema is not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(tagReads)

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual(["eslint(no-restricted-properties):4", "eslint(no-restricted-properties):6"])
      }),
    30_000
  )

  it.live(
    "the oxc, typescript and unicorn rules the preset enables run next to the effecttsgo and react plugins",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(defaultPluginRules)

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "oxc(const-comparisons):6",
          "oxc(const-comparisons):6",
          "oxc(no-accumulating-spread):2",
          "oxc(no-accumulating-spread):2",
          "typescript(require-array-sort-compare):4",
          "unicorn(no-useless-spread):8"
        ])
      }),
    30_000
  )

  it.live(
    "importing, re-exporting, lazily loading or requiring the app actor from an atoms module is reported, so the keymap stays the only sender of app events, and the app's selectors are not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(appActorImports, "src/keymap/policy.ts")

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "efftui(no-app-actor-import):1",
          "efftui(no-app-actor-import):11",
          "efftui(no-app-actor-import):13",
          "efftui(no-app-actor-import):17",
          "efftui(no-app-actor-import):2",
          "efftui(no-app-actor-import):3",
          "efftui(no-app-actor-import):4",
          "efftui(no-app-actor-import):5",
          "efftui(no-app-actor-import):9"
        ])
      }),
    30_000
  )

  it.live(
    "src/app/mount.tsx and test files may import the app actor, and a mount.tsx elsewhere may not",
    () =>
      Effect.gen(function* () {
        const inMount = yield* lintPolicy(appActorInMount, "src/app/mount.tsx")
        const inATest = yield* lintPolicy(appActorInMount, "src/app/policy.test.ts")
        const atTheRoot = yield* lintPolicy(appActorInMount, "src/mount.tsx")
        const elsewhere = yield* lintPolicy(appActorInMount, "src/keymap/mount.tsx")

        expect(inMount.reported).toEqual([])
        expect(inATest.reported).toEqual([])
        expect(atTheRoot.reported).toEqual(["efftui(no-app-actor-import):1"])
        expect(elsewhere.reported).toEqual(["efftui(no-app-actor-import):1"])
      }),
    30_000
  )

  it.live(
    "a view importing, re-exporting, lazily loading or requiring another view is reported, in its own section or another, and its own folder and app/views.ts are not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintBoundaries({
          "src/tracer/views/flame/machine.ts": viewImportsAnotherView,
          "src/tracer/views/flame/pane.ts": viewReExportsAnotherView,
          "src/metrics/views/tree/atoms.ts": viewOfAnotherSection
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/metrics/views/tree/atoms.ts:1 otherView",
          "src/tracer/views/flame/machine.ts:1 otherView",
          "src/tracer/views/flame/machine.ts:10 otherView",
          "src/tracer/views/flame/machine.ts:12 otherView",
          "src/tracer/views/flame/machine.ts:2 otherView",
          "src/tracer/views/flame/machine.ts:6 otherView",
          "src/tracer/views/flame/machine.ts:8 otherView",
          "src/tracer/views/flame/pane.ts:1 otherView"
        ])
      }),
    30_000
  )

  it.live(
    "a view importing its own or another section's wiring is reported, its section root, ui and app modules are not, and a section module or app importing a wiring is not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintBoundaries({
          "src/metrics/views/tree/machine.ts": viewImportsItsSection,
          "src/metrics/atoms.ts": importsWirings,
          "src/app/mount.tsx": importsWirings
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/metrics/views/tree/machine.ts:1 wiringFromView",
          "src/metrics/views/tree/machine.ts:2 wiringFromView"
        ])
      }),
    30_000
  )

  it.live(
    "a view importing a wiring or another view as .js or without an extension is reported, and a section module or app importing those wirings is not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintBoundaries({
          "src/metrics/views/tree/machine.ts": importsWiringSpellings,
          "src/tracer/views/flame/machine.ts": viewImportsViewSpellings,
          "src/metrics/atoms.ts": importsWiringSpellings,
          "src/tracer/atoms.ts": sectionImportsItsWiringSpellings,
          "src/app/mount.tsx": importsWiringSpellings
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/metrics/views/tree/machine.ts:1 wiringFromView",
          "src/metrics/views/tree/machine.ts:2 wiringFromView",
          "src/metrics/views/tree/machine.ts:3 wiringFromView",
          "src/metrics/views/tree/machine.ts:4 wiringFromView",
          "src/tracer/views/flame/machine.ts:1 otherView",
          "src/tracer/views/flame/machine.ts:2 otherView"
        ])
      }),
    30_000
  )

  it.live(
    "only a section's wiring, src/app, commands/atoms.ts and keymap/register.ts import views, and a wiring imports its own section's views only",
    () =>
      Effect.gen(function* () {
        const result = yield* lintBoundaries({
          "src/metrics/machine.ts": sectionImportsItsView,
          "src/ui/Header.tsx": importsTreeViewAtoms,
          "src/keymap/keybind.ts": importsTreeViewAtoms,
          "src/commands/selection.ts": importsTreeViewAtoms,
          "src/app/Header.tsx": importsTreeViewAtoms,
          "src/app/mount.tsx": importsTreeViewAtoms,
          "src/commands/atoms.ts": importsTreeViewAtoms,
          "src/keymap/register.ts": importsTreeViewAtoms,
          "src/testing/tracer-app.ts": importsTreeViewAtoms,
          "src/ui/layout.test.tsx": importsTreeViewAtoms,
          "src/tracer/wiring.ts": sectionWiring
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/commands/selection.ts:1 viewFromDomain",
          "src/keymap/keybind.ts:1 viewFromDomain",
          "src/metrics/machine.ts:1 viewFromDomain",
          "src/tracer/wiring.ts:2 foreignViews",
          "src/ui/Header.tsx:1 viewFromDomain"
        ])
      }),
    30_000
  )

  it.live(
    "a test inside a view folder is held to that view, and a section's test may import all its views and wiring",
    () =>
      Effect.gen(function* () {
        const result = yield* lintBoundaries({
          "src/tracer/views/tree/tracer-app.test.tsx": viewTest,
          "src/tracer/wiring.test.ts": sectionTest
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/tracer/views/tree/tracer-app.test.tsx:2 otherView",
          "src/tracer/views/tree/tracer-app.test.tsx:3 wiringFromView"
        ])
      }),
    30_000
  )

  it.live(
    "a raw <text>, <span> or styled text element is reported outside src/ui/SafeText.tsx, and SafeText with SafeSpan is not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(rawText, "policy.tsx")

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "react(forbid-elements):11",
          "react(forbid-elements):12",
          "react(forbid-elements):13",
          "react(forbid-elements):14",
          "react(forbid-elements):15",
          "react(forbid-elements):16",
          "react(forbid-elements):3",
          "react(forbid-elements):5"
        ])
      }),
    30_000
  )

  it.live(
    "every Effect runner is reported outside tests and src/testing, the entrypoint included",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({
          "src/app/policy.ts": effectRuns,
          "src/app/policy.test.ts": effectRuns,
          "src/app/policy.test.tsx": effectRuns,
          "src/testing/policy.ts": effectRuns,
          "src/index.tsx": effectRuns
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual(
          [
            ...reportedOnEveryRunnerLine("src/app/policy.ts", "eslint(no-restricted-properties)"),
            ...reportedOnEveryRunnerLine("src/index.tsx", "eslint(no-restricted-properties)"),
            ...reportedOnEveryRunnerLine("src/app/policy.test.ts", "efftui(no-manual-effect-run-in-tests)"),
            ...reportedOnEveryRunnerLine("src/app/policy.test.tsx", "efftui(no-manual-effect-run-in-tests)")
          ].toSorted()
        )
      }),
    30_000
  )

  it.live(
    "no-manual-effect-run-in-tests reports each Effect runner and ManagedRuntime.make in a test, passed as a value or read by a computed key too, and a plain object's runPromise is not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(manualRuns, "src/app/policy.test.ts")

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "efftui(no-manual-effect-run-in-tests):10",
          "efftui(no-manual-effect-run-in-tests):12",
          "efftui(no-manual-effect-run-in-tests):14",
          "efftui(no-manual-effect-run-in-tests):16",
          "efftui(no-manual-effect-run-in-tests):18",
          "efftui(no-manual-effect-run-in-tests):6",
          "efftui(no-manual-effect-run-in-tests):8"
        ])
      }),
    30_000
  )

  it.live(
    "no-manual-effect-run-in-tests reports a runner on a renamed Effect import, and building an Effect through it is not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(aliasedRun, "src/app/policy.test.ts")

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual(["efftui(no-manual-effect-run-in-tests):4"])
      }),
    30_000
  )

  it.live(
    "no-manual-effect-run-in-tests reports a runner destructured from Effect, and one destructured from a plain object is not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(destructuredRun, "src/app/policy.test.ts")

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual(["efftui(no-manual-effect-run-in-tests):4"])
      }),
    30_000
  )

  it.live(
    "no-manual-effect-run-in-tests reports runners reached through effect/Effect and effect/ManagedRuntime imports, and other members of those modules are not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(moduleRuns, "src/app/policy.test.ts")

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "efftui(no-manual-effect-run-in-tests):4",
          "efftui(no-manual-effect-run-in-tests):5",
          "efftui(no-manual-effect-run-in-tests):7"
        ])
      }),
    30_000
  )

  it.live(
    "it.effect, it.live from testEffect(layer), pure tests and a plain object's runners pass in a test",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(runnerTests, "src/app/policy.test.ts")

        expect(result).toEqual({ exitCode: ChildProcessSpawner.ExitCode(0), reported: [] })
      }),
    30_000
  )

  it.live(
    "a src/testing helper may run an Effect by hand, and the same code in a test may not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({
          "src/testing/policy.ts": runnerHelper,
          "src/app/policy.test.ts": runnerHelper
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual(["src/app/policy.test.ts efftui(no-manual-effect-run-in-tests):3"])
      }),
    30_000
  )

  it.live(
    "no-private-config-provider-in-tests reports a ConfigProvider layer given to Layer.provide in a test, inline, through a const, data-first, in an array and by a computed key",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(privateConfigProviders, "src/app/policy.test.ts")

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "efftui(no-private-config-provider-in-tests):11",
          "efftui(no-private-config-provider-in-tests):13",
          "efftui(no-private-config-provider-in-tests):5",
          "efftui(no-private-config-provider-in-tests):7",
          "efftui(no-private-config-provider-in-tests):9"
        ])
      }),
    30_000
  )

  it.live(
    "no-private-config-provider-in-tests finds Layer.provide and ConfigProvider.layer through renamed, namespace and named imports",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(importedConfigProviders, "src/app/policy.test.ts")

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "efftui(no-private-config-provider-in-tests):11",
          "efftui(no-private-config-provider-in-tests):7",
          "efftui(no-private-config-provider-in-tests):9"
        ])
      }),
    30_000
  )

  it.live(
    "Layer.provideMerge, Effect.provide, a provider that is given layers, other layers and a plain object's provide pass in a test",
    () =>
      Effect.gen(function* () {
        const result = yield* lintPolicy(mergedConfigProviders, "src/app/policy.test.ts")

        expect(result).toEqual({ exitCode: ChildProcessSpawner.ExitCode(0), reported: [] })
      }),
    30_000
  )

  it.live(
    "no-private-config-provider-in-tests checks .test.ts and .test.tsx files only",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({
          "src/app/policy.ts": privateConfigProviders,
          "src/testing/policy.ts": privateConfigProviders,
          "src/app/policy.test.tsx": privateConfigProviders
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/app/policy.test.tsx efftui(no-private-config-provider-in-tests):11",
          "src/app/policy.test.tsx efftui(no-private-config-provider-in-tests):13",
          "src/app/policy.test.tsx efftui(no-private-config-provider-in-tests):5",
          "src/app/policy.test.tsx efftui(no-private-config-provider-in-tests):7",
          "src/app/policy.test.tsx efftui(no-private-config-provider-in-tests):9"
        ])
      }),
    30_000
  )

  it.live(
    "bun:test lifecycle hooks are reported outside test files and the bunfig preload",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({
          "src/testing/policy.ts": testHooks,
          "src/app/policy.ts": testHooks,
          "src/app/policy.test.ts": testHooks,
          "src/app/policy.test.tsx": testHooks,
          "src/testing/session-cleanup.ts": testHooks
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/app/policy.ts eslint(no-restricted-imports):1",
          "src/app/policy.ts eslint(no-restricted-imports):1",
          "src/app/policy.ts eslint(no-restricted-imports):1",
          "src/app/policy.ts eslint(no-restricted-imports):1",
          "src/testing/policy.ts eslint(no-restricted-imports):1",
          "src/testing/policy.ts eslint(no-restricted-imports):1",
          "src/testing/policy.ts eslint(no-restricted-imports):1",
          "src/testing/policy.ts eslint(no-restricted-imports):1"
        ])
      }),
    30_000
  )

  it.live(
    "an import, re-export or dynamic import that climbs into a parent directory is reported, in a test too, and @efftui/ aliases and ./ siblings are not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({
          "src/app/policy.ts": parentImports,
          "src/app/policy.test.ts": parentImports
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual(
          ["src/app/policy.ts", "src/app/policy.test.ts"]
            .flatMap((file) => [1, 11, 2, 3, 7].map((line) => `${file} eslint(no-restricted-imports):${line}`))
            .toSorted()
        )
      }),
    30_000
  )

  it.live(
    "an import from the vendored repos/ is reported, in a test and in a program node runs directly too, and a sibling named repos is not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({
          "src/app/policy.ts": reposImports,
          "src/app/policy.test.ts": reposImports,
          "src/demo/debuggee.ts": reposImports
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/app/policy.test.ts eslint(no-restricted-imports):1",
          "src/app/policy.test.ts eslint(no-restricted-imports):2",
          "src/app/policy.test.ts eslint(no-restricted-imports):2",
          "src/app/policy.ts eslint(no-restricted-imports):1",
          "src/app/policy.ts eslint(no-restricted-imports):2",
          "src/app/policy.ts eslint(no-restricted-imports):2",
          "src/demo/debuggee.ts eslint(no-restricted-imports):1",
          "src/demo/debuggee.ts eslint(no-restricted-imports):2"
        ])
      }),
    30_000
  )

  it.live(
    "a program node runs directly imports relatively and an @efftui/ alias there is reported, while a fixture module bun loads is held to the alias",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({
          "src/debugger/fixtures/pausing-program.ts": nodeProgram,
          "src/demo/debuggee.ts": nodeProgram,
          "src/testing/run-fixture.ts": nodeProgram,
          "src/debugger/fixtures/fake-inspector.ts": nodeProgram
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/debugger/fixtures/fake-inspector.ts eslint(no-restricted-imports):3",
          "src/debugger/fixtures/pausing-program.ts eslint(no-restricted-imports):4",
          "src/demo/debuggee.ts eslint(no-restricted-imports):4",
          "src/testing/run-fixture.ts eslint(no-restricted-imports):4"
        ])
      }),
    30_000
  )

  it.live(
    "the npm launcher imports only node: built-ins, so it runs with nothing installed beside it",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({ "src/release/launcher/efftui.ts": launcherImports })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/release/launcher/efftui.ts eslint(no-restricted-imports):2",
          "src/release/launcher/efftui.ts eslint(no-restricted-imports):3",
          "src/release/launcher/efftui.ts eslint(no-restricted-imports):4",
          "src/release/launcher/efftui.ts eslint(no-restricted-imports):5"
        ])
      }),
    30_000
  )

  it.live(
    "the CPU guard's calibration workload imports only effect, so an app slowdown cannot move the baseline, while other src/testing modules may import the app",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({
          "src/testing/cpu-calibration.ts": calibrationImports,
          "src/testing/cpu-workload.ts": calibrationImports
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/testing/cpu-calibration.ts eslint(no-restricted-imports):3",
          "src/testing/cpu-calibration.ts eslint(no-restricted-imports):4",
          "src/testing/cpu-calibration.ts eslint(no-restricted-imports):5",
          "src/testing/cpu-calibration.ts eslint(no-restricted-imports):6",
          "src/testing/cpu-calibration.ts eslint(no-restricted-imports):7"
        ])
      }),
    30_000
  )

  it.live(
    "a make* service constructor imported through an @efftui/ alias or a ./ sibling is reported outside tests, and a package's constructor, other names and a namespace import are not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({
          "src/app/policy.ts": serviceConstructorImports,
          "src/app/policy.test.ts": serviceConstructorImports
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/app/policy.ts anti-slop-effect(no-service-constructor-imports):2",
          "src/app/policy.ts anti-slop-effect(no-service-constructor-imports):5"
        ])
      }),
    30_000
  )

  it.live(
    "the global BigInt, through globalThis too, and DateTime.makeUnsafe are reported in app code, and Effect's BigInt module, which shadows the global, and DateTime.make are not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({
          "src/heatmap/effect.ts": effectConversions,
          "src/heatmap/global.ts": globalConversions
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/heatmap/effect.ts eslint(no-restricted-properties):9",
          "src/heatmap/global.ts eslint(no-restricted-globals):1",
          "src/heatmap/global.ts eslint(no-restricted-globals):3",
          "src/heatmap/global.ts eslint(no-restricted-properties):5"
        ])
      }),
    30_000
  )

  it.live(
    "tests and src/testing may convert with the global BigInt and DateTime.makeUnsafe",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({
          "src/heatmap/effect.test.ts": effectConversions,
          "src/heatmap/global.test.tsx": globalConversions,
          "src/testing/effect.ts": effectConversions,
          "src/testing/global.ts": globalConversions
        })

        expect(result.reported).toEqual([])
      }),
    30_000
  )

  it.live(
    "no-raw-timers reports a raw timer in app code however it is reached, and a method, a shadowing local, a type-only import or export and other globals are not",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({
          "src/remote/policy.ts": rawTimers,
          "src/remote/reexport.ts": timerReExport,
          "src/remote/neighbours.ts": timerNeighbours,
          "src/remote/mixed.ts": mixedTimerImports,
          "src/remote/runtime-typeof.ts": runtimeTypeof,
          "src/remote/namespace.ts": runtimeNamespace,
          "src/remote/ambient-shadow.ts": ambientShadow,
          ...timerTypes,
          ...timerDeclarations
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/remote/ambient-shadow.ts efftui(no-raw-timers):3",
          "src/remote/mixed.ts efftui(no-raw-timers):1",
          "src/remote/mixed.ts efftui(no-raw-timers):2",
          "src/remote/mixed.ts efftui(no-raw-timers):3",
          "src/remote/mixed.ts efftui(no-raw-timers):5",
          "src/remote/namespace.ts efftui(no-raw-timers):2",
          "src/remote/policy.ts efftui(no-raw-timers):1",
          "src/remote/policy.ts efftui(no-raw-timers):10",
          "src/remote/policy.ts efftui(no-raw-timers):12",
          "src/remote/policy.ts efftui(no-raw-timers):14",
          "src/remote/policy.ts efftui(no-raw-timers):16",
          "src/remote/policy.ts efftui(no-raw-timers):2",
          "src/remote/policy.ts efftui(no-raw-timers):24",
          "src/remote/policy.ts efftui(no-raw-timers):28",
          "src/remote/policy.ts efftui(no-raw-timers):3",
          "src/remote/policy.ts efftui(no-raw-timers):30",
          "src/remote/policy.ts efftui(no-raw-timers):32",
          "src/remote/policy.ts efftui(no-raw-timers):34",
          "src/remote/policy.ts efftui(no-raw-timers):4",
          "src/remote/policy.ts efftui(no-raw-timers):6",
          "src/remote/policy.ts efftui(no-raw-timers):8",
          "src/remote/reexport.ts efftui(no-raw-timers):1",
          "src/remote/reexport.ts efftui(no-raw-timers):3",
          "src/remote/runtime-typeof.ts anti-slop(no-runtime-typeof):1",
          "src/remote/runtime-typeof.ts efftui(no-raw-timers):1"
        ])
      }),
    30_000
  )

  it.live(
    "tests and src/testing may use raw timers",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({
          "src/remote/policy.test.ts": rawTimers,
          "src/remote/reexport.test.tsx": timerReExport,
          "src/testing/policy.ts": rawTimers
        })

        expect(result.reported).toEqual([])
      }),
    30_000
  )

  it.live(
    "the perf job's raw-timer check reports only raw timers, with the same exemptions",
    () =>
      Effect.gen(function* () {
        const result = yield* lintTimers({
          "src/remote/policy.ts": rawTimers,
          "src/remote/policy.test.ts": rawTimers,
          "src/testing/policy.ts": rawTimers,
          "src/remote/mixed.ts": mixedTimerImports,
          "src/remote/runtime-typeof.ts": runtimeTypeof,
          "src/remote/reexport.ts": timerReExport,
          "src/remote/namespace.ts": runtimeNamespace,
          "src/remote/ambient-shadow.ts": ambientShadow,
          ...timerTypes,
          ...timerDeclarations,
          "src/heatmap/global.ts": globalConversions,
          "src/app/ternary.ts": ternaries
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/remote/ambient-shadow.ts efftui(no-raw-timers):3",
          "src/remote/mixed.ts efftui(no-raw-timers):1",
          "src/remote/mixed.ts efftui(no-raw-timers):2",
          "src/remote/mixed.ts efftui(no-raw-timers):3",
          "src/remote/mixed.ts efftui(no-raw-timers):5",
          "src/remote/namespace.ts efftui(no-raw-timers):2",
          "src/remote/policy.ts efftui(no-raw-timers):1",
          "src/remote/policy.ts efftui(no-raw-timers):10",
          "src/remote/policy.ts efftui(no-raw-timers):12",
          "src/remote/policy.ts efftui(no-raw-timers):14",
          "src/remote/policy.ts efftui(no-raw-timers):16",
          "src/remote/policy.ts efftui(no-raw-timers):2",
          "src/remote/policy.ts efftui(no-raw-timers):24",
          "src/remote/policy.ts efftui(no-raw-timers):28",
          "src/remote/policy.ts efftui(no-raw-timers):3",
          "src/remote/policy.ts efftui(no-raw-timers):30",
          "src/remote/policy.ts efftui(no-raw-timers):32",
          "src/remote/policy.ts efftui(no-raw-timers):34",
          "src/remote/policy.ts efftui(no-raw-timers):4",
          "src/remote/policy.ts efftui(no-raw-timers):6",
          "src/remote/policy.ts efftui(no-raw-timers):8",
          "src/remote/reexport.ts efftui(no-raw-timers):1",
          "src/remote/reexport.ts efftui(no-raw-timers):3",
          "src/remote/runtime-typeof.ts efftui(no-raw-timers):1"
        ])
      }),
    30_000
  )

  it.live(
    "an override that redefines a restricted rule keeps every base entry except the ones it exists to allow",
    () =>
      Effect.gen(function* () {
        const overrides = yield* restrictedRuleOverrides

        expect(overrides).toEqual([
          {
            files: ["**/*.test.ts", "**/*.test.tsx", "**/src/testing/**"],
            rule: "no-restricted-globals",
            allows: ["BigInt"],
            adds: []
          },
          {
            files: ["**/*.test.ts", "**/*.test.tsx", "**/src/testing/**"],
            rule: "no-restricted-properties",
            allows: [...effectRunners.map((runner) => `Effect.${runner}`), "globalThis.BigInt", "DateTime.makeUnsafe"],
            adds: []
          },
          {
            files: ["**/*.test.ts", "**/*.test.tsx", "**/src/testing/session-cleanup.ts"],
            rule: "no-restricted-imports",
            allows: ["bun:test { afterAll, afterEach, beforeAll, beforeEach }"],
            adds: []
          },
          {
            files: [
              "**/src/debugger/fixtures/*-program.ts",
              "**/src/demo/debuggee.ts",
              "**/src/testing/run-fixture.ts"
            ],
            rule: "no-restricted-imports",
            allows: [String.raw`^\.\./`],
            adds: ["^@efftui/"]
          },
          {
            files: ["**/src/testing/cpu-calibration.ts"],
            rule: "no-restricted-imports",
            allows: [],
            adds: ["^([^e]|e[^f]|ef[^f]|eff[^e]|effe[^c]|effec[^t]|effect[^/])"]
          },
          {
            files: ["**/src/release/launcher/**"],
            rule: "no-restricted-imports",
            allows: [],
            adds: ["^([^n]|n[^o]|no[^d]|nod[^e]|node[^:])"]
          }
        ])
      })
  )

  it.live(
    "where Effects may run, reading _tag and taking from a Queue in batches are still reported",
    () =>
      Effect.gen(function* () {
        const result = yield* lintFiles({
          "src/app/policy.test.ts": bannedInTestsToo,
          "src/testing/policy.ts": bannedInTestsToo
        })

        expect(result.exitCode).toBe(rejected)
        expect(result.reported).toEqual([
          "src/app/policy.test.ts eslint(no-restricted-imports):2",
          "src/app/policy.test.ts eslint(no-restricted-properties):4",
          "src/app/policy.test.ts eslint(no-restricted-properties):6",
          "src/testing/policy.ts eslint(no-restricted-imports):2",
          "src/testing/policy.ts eslint(no-restricted-properties):4",
          "src/testing/policy.ts eslint(no-restricted-properties):6"
        ])
      }),
    30_000
  )
})
