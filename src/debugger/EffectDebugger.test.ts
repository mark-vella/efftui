import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as References from "effect/References"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { fileURLToPath } from "node:url"

import { testEffect } from "@efftui/testing/effect-test.ts"

import {
  CurrentFiberHookTaken,
  DebuggeeState,
  DebuggerAlreadyAttached,
  EffectDebugger,
  FiberId,
  FiberNotFound,
  ForeignInstrumentation,
  InstrumentationConflict,
  InstrumentationFailed,
  RemoteValue,
  SpanFrame,
  effectDebuggerLayer,
} from "./EffectDebugger.ts"
import type { DebugSession, FiberInfo, Variable } from "./EffectDebugger.ts"
import { InspectorClient, InspectorError, InspectorUnresponsive, inspectorClientLayer } from "./InspectorClient.ts"
import type { InspectorUrl } from "./InspectorClient.ts"
import { debuggeeTestTimeout, greeterKeyIn, spawnInspectable } from "./fixtures/inspectable-process.ts"
import type { InspectorRuntime } from "./fixtures/inspectable-process.ts"
import { instrumentationApi, instrumentationOwner, instrumentationVersion } from "./instrumentation.ts"
import { jsonLiteral } from "./json-literal.ts"

const it = testEffect(Layer.mergeAll(effectDebuggerLayer, inspectorClientLayer))

const fixturePath = (fixture: string) => fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url))

const launch = Effect.fnUntraced(function* (runtime: InspectorRuntime, fixture: string) {
  const debuggee = yield* spawnInspectable(runtime, fixture)
  const effectDebugger = yield* EffectDebugger
  const session = yield* effectDebugger.attach(debuggee.url)

  return { debuggee, session }
})

const evaluateIn = <A>(url: InspectorUrl, expression: string, reply: Schema.Decoder<A>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const inspector = yield* InspectorClient
      const connection = yield* inspector.connect(url)

      return yield* connection.send("Runtime.evaluate", { expression, returnByValue: true }, reply)
    }),
  )

const NumberReply = Schema.Struct({ result: Schema.Struct({ value: Schema.Int }) })

const plantInstrumentation = (url: InspectorUrl, api: string) =>
  evaluateIn(url, `${instrumentationApi} = ${api}`, Schema.Json)

const foreignWritesKey = jsonLiteral("fixture/foreignWrites")

const attributeReadsKey = jsonLiteral("fixture/attributeReads")

const fiberEntry = (id: number, span: string | null) =>
  jsonLiteral({
    id,
    current: id === 3,
    interruptible: true,
    interrupted: false,
    children: [],
    firstSeenAt: 0,
    seenFor: 5,
    span,
    location: null,
  })

const plantForeignFiberHook = (url: InspectorUrl, configurable: boolean) =>
  evaluateIn(
    url,
    `(() => {
      const key = "~effect/Fiber/currentFiber"
      const chained = Object.getOwnPropertyDescriptor(globalThis, key)
      let fiber = globalThis[key]
      globalThis[${foreignWritesKey}] = 0
      Object.defineProperty(globalThis, key, {
        configurable: ${configurable},
        get: () => fiber,
        set: (next) => {
          fiber = next
          globalThis[${foreignWritesKey}] += 1
          if (chained && chained.set) chained.set.call(globalThis, next)
        }
      })
    })()`,
    Schema.Json,
  )

const foreignWritesAfterDetach = Effect.fnUntraced(function* (url: InspectorUrl) {
  const before = yield* evaluateIn(url, `globalThis[${foreignWritesKey}]`, NumberReply)

  const after = yield* evaluateIn(url, `globalThis[${foreignWritesKey}]`, NumberReply).pipe(
    Effect.repeat({
      until: ({ result }) => result.value > before.result.value,
      schedule: Schedule.spaced("20 millis"),
    }),
    Effect.timeout("5 seconds"),
  )

  return after.result.value - before.result.value
})

const servicesAtDefectPause = (url: InspectorUrl) =>
  Effect.scoped(
    Effect.gen(function* () {
      const effectDebugger = yield* EffectDebugger
      const session = yield* effectDebugger.attach(url)
      yield* session.setPauseOnDefects(true)
      yield* awaitPause(session)

      return (yield* session.context).map((variable) => variable.name)
    }),
  )

const attach = (runtime: InspectorRuntime, fixture: string) =>
  launch(runtime, fixture).pipe(Effect.map(({ session }) => session))

const awaitState = <S extends DebuggeeState>(session: DebugSession, predicate: (state: DebuggeeState) => state is S) =>
  session.state.pipe(
    Stream.filter(predicate),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.timeout("5 seconds"),
    Effect.orDie,
  )

const awaitPause = (session: DebugSession) => awaitState(session, DebuggeeState.$is("Paused"))

const display = RemoteValue.$match({
  Primitive: (value) => value.display,
  Reference: (value) => value.display,
})

const rows = (variables: ReadonlyArray<Variable>) =>
  variables.map((variable) => [variable.name, display(variable.value)])

const expand = (session: DebugSession, variable: Variable) =>
  RemoteValue.$match(variable.value, {
    Primitive: () => Effect.succeed(Array.empty<Variable>()),
    Reference: ({ objectId }) => session.children(objectId),
  })

const spanSummary = SpanFrame.$match({
  Span: ({ name, location, attributes }) => ({
    name,
    location: Option.getOrNull(location),
    attributes: rows(attributes),
  }),
  ExternalSpan: ({ spanId }) => ({ name: `external ${spanId}`, location: null, attributes: [] }),
})

const spanId = SpanFrame.$match({
  Span: (frame) => frame.spanId,
  ExternalSpan: (frame) => frame.spanId,
})

const currentFiber = (fibers: ReadonlyArray<FiberInfo>) => fibers.find((fiber) => fiber.current)

const revealedDefectThenResume = Effect.fnUntraced(function* (session: DebugSession) {
  yield* awaitPause(session)
  const reveal = yield* session.takePauseReveal

  yield* session.resume
  yield* awaitState(session, DebuggeeState.$is("Running"))

  return reveal.values.map((variable) => display(variable.value).split("\n")[0])
})

const pauseReasons: Array<{
  runtime: InspectorRuntime
  debuggerStatement: string
  debuggerStatementLine: number
  pauseRequest: string
}> = [
  { runtime: "node", debuggerStatement: "other", debuggerStatementLine: 12, pauseRequest: "other" },
  {
    runtime: "bun",
    debuggerStatement: "DebuggerStatement",
    debuggerStatementLine: 9,
    pauseRequest: "PauseOnNextStatement",
  },
]

describe.each(pauseReasons)("EffectDebugger attached to a $runtime program", ({ runtime, ...reasons }) => {
  it.live(
    "reads the paused fiber's services and expands them lazily",
    () =>
      Effect.gen(function* () {
        const session = yield* attach(runtime, "pausing-program.ts")
        yield* awaitPause(session)

        const context = yield* session.context
        const greeter = context.find((variable) => variable.name === greeterKeyIn("pausing-program"))
        const greeterFields = greeter === undefined ? [] : yield* expand(session, greeter)

        expect(context.map((variable) => variable.name)).toContain(greeterKeyIn("pausing-program"))
        expect(rows(greeterFields)).toEqual([["greeting", '"hello"']])
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "reads the paused fiber's span stack with attributes and call sites",
    () =>
      Effect.gen(function* () {
        const session = yield* attach(runtime, "pausing-program.ts")
        yield* awaitPause(session)

        const spans = yield* session.spanStack

        expect(spans.map(spanSummary)).toEqual([
          {
            name: "fixture.inner",
            location: { path: fixturePath("pausing-program.ts"), line: 16, column: 10 },
            attributes: [["fixture.attempt", "1"]],
          },
          {
            name: "fixture.outer",
            location: { path: fixturePath("pausing-program.ts"), line: 17, column: 10 },
            attributes: [],
          },
        ])
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "lists the paused fiber with its innermost span's location and attributes, and its forked child",
    () =>
      Effect.gen(function* () {
        const session = yield* attach(runtime, "pausing-program.ts")
        yield* awaitPause(session)

        const fibers = yield* session.fibers
        const paused = yield* Effect.fromNullishOr(currentFiber(fibers)).pipe(Effect.orDie)
        const now = yield* DateTime.now

        expect(paused.span).toEqual(Option.some("fixture.inner"))
        expect(paused.location).toEqual(Option.some({ path: fixturePath("pausing-program.ts"), line: 16, column: 10 }))
        expect(rows(paused.attributes)).toEqual([["fixture.attempt", "1"]])
        expect(paused.interruptible).toBe(true)
        expect(paused.interrupted).toBe(false)
        expect(DateTime.toEpochMillis(paused.firstSeenAt)).toBeLessThanOrEqual(DateTime.toEpochMillis(now))
        expect(Duration.toMillis(paused.seenFor)).toBeGreaterThanOrEqual(0)
        expect(Duration.toMillis(paused.seenFor)).toBeLessThan(Duration.toMillis(Duration.seconds(8)))
        expect(paused.children).toHaveLength(1)
        expect(fibers.filter((fiber) => paused.children.includes(fiber.id)).map((fiber) => fiber.current)).toEqual([
          false,
        ])
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "resumes the program until it pauses again",
    () =>
      Effect.gen(function* () {
        const session = yield* attach(runtime, "pausing-program.ts")
        const firstPause = yield* awaitPause(session)
        const before = yield* session.spanStack

        yield* session.resume
        yield* awaitState(session, DebuggeeState.$is("Running"))
        yield* awaitPause(session)
        const after = yield* session.spanStack

        expect(firstPause).toEqual(
          DebuggeeState.Paused({
            reason: reasons.debuggerStatement,
            location: Option.some({
              path: fixturePath("pausing-program.ts"),
              line: reasons.debuggerStatementLine,
              column: 3,
            }),
          }),
        )
        expect(after.map(spanSummary).map(({ name }) => name)).toEqual(["fixture.inner", "fixture.outer"])
        expect(after.map(spanId)).not.toEqual(before.map(spanId))
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "pauses a running program on request",
    () =>
      Effect.gen(function* () {
        const session = yield* attach(runtime, "defect-program.ts")

        yield* session.pause
        const paused = yield* awaitPause(session)

        expect(paused.reason).toBe(reasons.pauseRequest)
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "ends the state stream with Detached once the debuggee exits",
    () =>
      Effect.gen(function* () {
        const { debuggee, session } = yield* launch(runtime, "pausing-program.ts")

        yield* debuggee.terminate
        const states = yield* session.state.pipe(Stream.runCollect, Effect.timeout("5 seconds"), Effect.orDie)

        expect(Array.last(states)).toEqual(Option.some(DebuggeeState.Detached()))
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "interrupts a fiber by id and rejects an unknown id",
    () =>
      Effect.gen(function* () {
        const session = yield* attach(runtime, "pausing-program.ts")
        yield* awaitPause(session)

        const fibers = yield* session.fibers
        const child = yield* Effect.fromNullishOr(currentFiber(fibers)?.children[0]).pipe(Effect.orDie)
        yield* session.interruptFiber(child)
        const remaining = (yield* session.fibers).map((fiber) => fiber.id)
        const unknownFiber = yield* session.interruptFiber(FiberId.make(9999)).pipe(Effect.flip)

        expect(remaining).not.toContain(child)
        expect(unknownFiber).toEqual(FiberNotFound.make({ fiberId: FiberId.make(9999) }))
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "pauses on a fiber defect once pause-on-defects is enabled",
    () =>
      Effect.gen(function* () {
        const session = yield* attach(runtime, "defect-program.ts")

        const initially = yield* session.pauseOnDefects
        const armed = yield* session.setPauseOnDefects(true)
        const paused = yield* awaitPause(session)
        const reveal = yield* session.takePauseReveal
        const revealAgain = yield* session.takePauseReveal

        expect([initially, armed]).toEqual([false, true])
        expect(paused.reason).toBe(reasons.debuggerStatement)
        expect(Option.getOrNull(reveal.location)).toEqual({
          path: fixturePath("defect-program.ts"),
          line: 10,
          column: 73,
        })
        expect(reveal.values.map((variable) => variable.name)).toEqual(["Fiber Defect"])
        expect(reveal.values.map((variable) => display(variable.value).split("\n")[0])).toEqual([
          "Error: fixture defect",
        ])
        expect(revealAgain).toEqual({ location: Option.none(), values: [] })
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "shows the dying fiber's services, spans, and fiber at a defect pause",
    () =>
      Effect.gen(function* () {
        const session = yield* attach(runtime, "defect-program.ts")

        yield* session.setPauseOnDefects(true)
        yield* awaitPause(session)
        const context = yield* session.context
        const spans = yield* session.spanStack
        const fibers = yield* session.fibers
        const dying = currentFiber(fibers)

        expect(context.map((variable) => variable.name)).toContain(greeterKeyIn("defect-program"))
        expect(spans.map(spanSummary).map(({ name }) => name)).toEqual(["fixture.worker"])
        expect(dying?.span).toEqual(Option.some("fixture.worker"))
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "pauses once for a defect that propagates to a joining parent",
    () =>
      Effect.gen(function* () {
        const session = yield* attach(runtime, "joined-defect-program.ts")

        yield* session.setPauseOnDefects(true)
        const defects = yield* Effect.forEach([1, 2, 3], () => revealedDefectThenResume(session), { concurrency: 1 })
        const attempts = defects.flat().map((defect) => Number(/fixture defect (\d+)/.exec(defect ?? "")?.[1]))

        expect(attempts.map((attempt) => attempt - (attempts[0] ?? 0))).toEqual([0, 1, 2])
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "pauses again on a reused defect once pause-on-defects is re-armed",
    () =>
      Effect.gen(function* () {
        const session = yield* attach(runtime, "constant-defect-program.ts")

        yield* session.setPauseOnDefects(true)
        const first = yield* revealedDefectThenResume(session)
        const disarmed = yield* session.setPauseOnDefects(false)
        const rearmed = yield* session.setPauseOnDefects(true)
        const second = yield* revealedDefectThenResume(session)

        expect([disarmed, rearmed]).toEqual([false, true])
        expect([first, second]).toEqual([["Error: constant defect"], ["Error: constant defect"]])
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "turns pause-on-defects off when the session detaches",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* spawnInspectable(runtime, "defect-program.ts")
        const effectDebugger = yield* EffectDebugger

        const enabled = yield* Effect.scoped(
          effectDebugger.attach(debuggee.url).pipe(Effect.flatMap((session) => session.setPauseOnDefects(true))),
        )

        const later = yield* effectDebugger.attach(debuggee.url)
        const laterPauseOnDefects = yield* later.pauseOnDefects

        expect(enabled).toBe(true)
        expect(laterPauseOnDefects).toBe(false)
      }),
    debuggeeTestTimeout,
  )
})

describe.each<InspectorRuntime>(["node", "bun"])("EffectDebugger meeting existing instrumentation in %s", (runtime) => {
  it.live(
    "refuses to attach over instrumentation installed by another tool",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* spawnInspectable(runtime, "pausing-program.ts")
        yield* plantInstrumentation(debuggee.url, "{}")

        const effectDebugger = yield* EffectDebugger
        const error = yield* effectDebugger.attach(debuggee.url).pipe(Effect.flip)

        expect(error).toEqual(
          InstrumentationConflict.make({
            reason: ForeignInstrumentation.make({ owner: Option.none(), version: Option.none() }),
          }),
        )
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "refuses to attach over an older version of its own instrumentation",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* spawnInspectable(runtime, "pausing-program.ts")
        yield* plantInstrumentation(debuggee.url, `{ owner: "@markvella/efftui", version: 0 }`)

        const effectDebugger = yield* EffectDebugger
        const error = yield* effectDebugger.attach(debuggee.url).pipe(Effect.flip)

        expect(error).toEqual(
          InstrumentationConflict.make({
            reason: ForeignInstrumentation.make({
              owner: Option.some("@markvella/efftui"),
              version: Option.some(0),
            }),
          }),
        )
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "refuses to attach over version 3 of its own instrumentation, the last one with a pause-on-defects toggle",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* spawnInspectable(runtime, "pausing-program.ts")
        yield* plantInstrumentation(
          debuggee.url,
          `{ owner: "@markvella/efftui", version: 3, togglePauseOnDefects: () => true }`,
        )

        const effectDebugger = yield* EffectDebugger
        const error = yield* effectDebugger.attach(debuggee.url).pipe(Effect.flip)

        expect(error).toEqual(
          InstrumentationConflict.make({
            reason: ForeignInstrumentation.make({
              owner: Option.some("@markvella/efftui"),
              version: Option.some(3),
            }),
          }),
        )
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "shares the current-fiber hook with a tool that installed it first",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* spawnInspectable(runtime, "defect-program.ts")
        yield* plantForeignFiberHook(debuggee.url, true)

        const services = yield* servicesAtDefectPause(debuggee.url)
        const foreignWrites = yield* foreignWritesAfterDetach(debuggee.url)

        expect(foreignWrites).toBeGreaterThan(0)
        expect(services).toContain(greeterKeyIn("defect-program"))
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "keeps the dying fiber in view when another tool chains onto its hook",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* spawnInspectable(runtime, "defect-program.ts")
        const effectDebugger = yield* EffectDebugger
        yield* Effect.scoped(effectDebugger.attach(debuggee.url))
        yield* plantForeignFiberHook(debuggee.url, true)

        const services = yield* servicesAtDefectPause(debuggee.url)
        const foreignWrites = yield* foreignWritesAfterDetach(debuggee.url)

        expect(foreignWrites).toBeGreaterThan(0)
        expect(services).toContain(greeterKeyIn("defect-program"))
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "refuses to attach when another tool holds the current-fiber hook without letting it be redefined",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* spawnInspectable(runtime, "defect-program.ts")
        yield* plantForeignFiberHook(debuggee.url, false)

        const effectDebugger = yield* EffectDebugger
        const error = yield* effectDebugger.attach(debuggee.url).pipe(Effect.flip)

        expect(error).toEqual(InstrumentationConflict.make({ reason: CurrentFiberHookTaken.make({}) }))
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "reports a throwing or malformed instrumentation call as InstrumentationFailed",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* spawnInspectable(runtime, "pausing-program.ts")
        yield* plantInstrumentation(
          debuggee.url,
          `{
          owner: ${jsonLiteral(instrumentationOwner)},
          version: ${instrumentationVersion},
          context: () => { throw new Error("broken context") },
          fibers: () => "not a list of fibers"
        }`,
        )
        const effectDebugger = yield* EffectDebugger
        const session = yield* effectDebugger.attach(debuggee.url)

        const contextFailure = yield* session.context.pipe(Effect.flip)
        const fibersFailure = yield* session.fibers.pipe(Effect.flip)

        expect(contextFailure).toBeInstanceOf(InstrumentationFailed)
        expect(contextFailure).toMatchObject({ operation: "context" })
        expect(contextFailure.message.split("\n")[0]).toBe(
          "the Effect instrumentation failed in context: Error: broken context",
        )
        expect(fibersFailure).toBeInstanceOf(InstrumentationFailed)
        expect(fibersFailure).toMatchObject({ operation: "fibers" })
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "reads the span attributes of every fiber in one evaluation",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* spawnInspectable(runtime, "pausing-program.ts")
        yield* plantInstrumentation(
          debuggee.url,
          `{
          owner: ${jsonLiteral(instrumentationOwner)},
          version: ${instrumentationVersion},
          fibers: () => [${fiberEntry(3, "demo.order")}, ${fiberEntry(4, "demo.restock")}, ${fiberEntry(5, null)}],
          fiberSpanAttributes: () => {
            globalThis[${attributeReadsKey}] = (globalThis[${attributeReadsKey}] ?? 0) + 1
            return { 3: { "order.id": 42 }, 4: { "restock.sku": "kettle-01", "restock.quantity": 12 } }
          }
        }`,
        )

        const fibers = yield* Effect.scoped(
          EffectDebugger.use((effectDebugger) => effectDebugger.attach(debuggee.url)).pipe(
            Effect.flatMap((session) => session.fibers),
          ),
        )

        const reads = yield* evaluateIn(debuggee.url, `globalThis[${attributeReadsKey}]`, NumberReply)

        expect(fibers.map((fiber) => ({ id: fiber.id, attributes: rows(fiber.attributes) }))).toEqual([
          { id: FiberId.make(3), attributes: [["order.id", "42"]] },
          {
            id: FiberId.make(4),
            attributes: [
              ["restock.sku", '"kettle-01"'],
              ["restock.quantity", "12"],
            ],
          },
          { id: FiberId.make(5), attributes: [] },
        ])
        expect(reads.result.value).toBe(1)
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "skips a span frame or fiber it cannot read, logs a warning naming its index, and keeps the rest",
    () =>
      Effect.gen(function* () {
        const warnings: Array<{ readonly message: string; readonly operation: unknown; readonly entryIndex: unknown }> =
          []

        const collectWarnings = Logger.layer([
          Logger.make(({ logLevel, message, fiber }) => {
            if (logLevel === "Warn") {
              warnings.push({
                message: String(Array.ensure(message)[0]),
                operation: fiber.getRef(References.CurrentLogAnnotations)["debugger.operation"],
                entryIndex: fiber.getRef(References.CurrentLogAnnotations)["debugger.entryIndex"],
              })
            }
          }),
        ])

        const debuggee = yield* spawnInspectable(runtime, "pausing-program.ts")
        yield* plantInstrumentation(
          debuggee.url,
          `{
          owner: ${jsonLiteral(instrumentationOwner)},
          version: ${instrumentationVersion},
          spanStack: () => [
            { _tag: "Span", spanId: 7, traceId: "trace", name: "unreadable", location: null },
            { _tag: "Span", spanId: "order", traceId: "trace", name: "demo.order", location: null }
          ],
          spanAttributes: (index) => (index === 1 ? { "order.id": 42 } : {}),
          fibers: () => [
            {
              id: 3,
              current: true,
              interruptible: true,
              interrupted: false,
              children: [],
              firstSeenAt: 0,
              seenFor: 5,
              span: null,
              location: null
            },
            { id: "not a fiber id" }
          ],
          fiberSpanAttributes: () => ({})
        }`,
        )
        const effectDebugger = yield* EffectDebugger
        const session = yield* effectDebugger.attach(debuggee.url)

        const spans = yield* session.spanStack.pipe(Effect.provide(collectWarnings))
        const fibers = yield* session.fibers.pipe(Effect.provide(collectWarnings))

        expect(spans.map(spanSummary)).toEqual([
          { name: "demo.order", location: null, attributes: [["order.id", "42"]] },
        ])
        expect(fibers.map((fiber) => fiber.id)).toEqual([FiberId.make(3)])
        expect(warnings).toEqual([
          { message: "EffectDebugger skipped an unreadable entry", operation: "spanStack", entryIndex: 0 },
          { message: "EffectDebugger skipped an unreadable entry", operation: "fibers", entryIndex: 1 },
        ])
      }),
    debuggeeTestTimeout,
  )
})

it.live(
  "reports which inspector dialect each runtime speaks",
  () =>
    Effect.gen(function* () {
      const node = yield* attach("node", "pausing-program.ts")
      const bun = yield* attach("bun", "pausing-program.ts")

      expect([node.dialect, bun.dialect]).toEqual(["Cdp", "WebKit"])
    }),
  debuggeeTestTimeout,
)

it.live(
  "refuses a second debugger on a running Bun program with DebuggerAlreadyAttached while the first stays attached",
  () =>
    Effect.gen(function* () {
      const { debuggee, session } = yield* launch("bun", "defect-program.ts")
      const effectDebugger = yield* EffectDebugger

      const second = yield* effectDebugger.attach(debuggee.url).pipe(Effect.flip)
      yield* session.setPauseOnDefects(true)
      yield* awaitPause(session)
      const services = (yield* session.context).map((variable) => variable.name)

      expect(second).toEqual(DebuggerAlreadyAttached.make({}))
      expect(services).toContain(greeterKeyIn("defect-program"))
    }),
  debuggeeTestTimeout,
)

it.live(
  "fails a second debugger with InspectorUnresponsive while the first holds a Bun program paused",
  () =>
    Effect.gen(function* () {
      const { debuggee, session } = yield* launch("bun", "pausing-program.ts")
      const effectDebugger = yield* EffectDebugger

      yield* awaitPause(session)
      // Bun serves a paused program only to the connections it had when the pause began. A reply to the first debugger
      // during the pause shows that set is fixed, so the second connects after it.
      yield* session.context
      const second = yield* effectDebugger.attach(debuggee.url).pipe(Effect.flip)

      expect(second).toEqual(
        InspectorError.make({
          reason: InspectorUnresponsive.make({ url: debuggee.url.href, timeout: Duration.seconds(3) }),
        }),
      )
    }),
  debuggeeTestTimeout,
)
