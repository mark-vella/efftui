import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

import { testEffect } from "@efftui/testing/effect-test.ts"

import { CurrentSession, currentSessionLayer } from "./CurrentSession.ts"
import { DebuggeeState } from "./EffectDebugger.ts"
import type { DebugSession } from "./EffectDebugger.ts"
import { InspectorConnectFailed, InspectorUrl } from "./InspectorClient.ts"
import * as Inspectable from "./fixtures/inspectable-process.ts"

const it = testEffect(currentSessionLayer)

const stateTag = DebuggeeState.$match({
  Running: () => "Running",
  Paused: () => "Paused",
  Detached: () => "Detached",
})

const nextPause = (session: DebugSession) =>
  session.state.pipe(
    Stream.filter(DebuggeeState.$is("Paused")),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.timeout("5 seconds"),
    Effect.orDie,
  )

const lastState = (session: DebugSession) =>
  session.state.pipe(Stream.runLast, Effect.flatMap(Effect.fromOption), Effect.map(stateTag), Effect.orDie)

const servedServices = (session: DebugSession) =>
  session.context.pipe(Effect.map((context) => Array.map(context, (variable) => variable.name)))

describe.each<Inspectable.InspectorRuntime>(["node", "bun"])("CurrentSession with a %s debuggee", (runtime) => {
  it.live(
    "attaches a session that follows the debuggee's pauses, and detach closes it",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* Inspectable.spawnInspectable(runtime, "pausing-program.ts")
        const current = yield* CurrentSession

        const session = yield* current.attach(debuggee.url)
        yield* nextPause(session)
        const services = yield* servedServices(session)
        yield* current.detach
        const after = yield* lastState(session)

        expect(session.dialect).toBe(runtime === "node" ? "Cdp" : "WebKit")
        expect(services).toContain(Inspectable.greeterKeyIn("pausing-program"))
        expect(after).toBe("Detached")
      }),
    Inspectable.debuggeeTestTimeout,
  )

  it.live(
    "attaching again to the same debuggee closes the first session before the second attaches",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* Inspectable.spawnInspectable(runtime, "pausing-program.ts")
        const current = yield* CurrentSession

        const first = yield* current.attach(debuggee.url)
        yield* nextPause(first)
        const second = yield* current.attach(debuggee.url)
        yield* nextPause(second)

        const firstState = yield* lastState(first)
        expect(firstState).toBe("Detached")
        const services = yield* servedServices(second)
        expect(services).toContain(Inspectable.greeterKeyIn("pausing-program"))
      }),
    Inspectable.debuggeeTestTimeout,
  )
})

it.live(
  "a failed attach fails with the address it could not reach",
  () =>
    Effect.gen(function* () {
      const url = yield* Function.pipe("ws://127.0.0.1:1/nobody", Schema.decodeEffect(InspectorUrl))
      const current = yield* CurrentSession

      const error = yield* current.attach(url).pipe(Effect.flip)

      expect(error).toMatchObject({ reason: InspectorConnectFailed.make({ url: url.href, cause: expect.anything() }) })
    }),
  Inspectable.debuggeeTestTimeout,
)
