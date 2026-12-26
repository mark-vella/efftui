import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

import type { AppLayer } from "@efftui/app/runtime.ts"
import type { SurfaceId } from "@efftui/app/surfaces.ts"
import * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import * as DevToolsDomain from "@efftui/devtools/domain.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"
import type { TestRendererSetup } from "@opentui/core/testing"

import { appLayerOn } from "./app-layer.ts"
import * as AppSession from "./app-session.ts"
import { debugOver } from "./debug-session.ts"
import { counter, polledMetrics } from "./metrics-app.ts"

const variable = (text: string) => ({ name: text, value: EffectDebugger.RemoteValue.Primitive({ display: text }) })

const pausedIn = (text: string, defect: boolean): EffectDebugger.DebugSession => ({
  dialect: "Cdp",
  state: Stream.never,
  pause: Effect.void,
  resume: Effect.void,
  context: Effect.succeed([variable(text)]),
  spanStack: Effect.succeed([
    EffectDebugger.SpanFrame.Span({
      spanId: "order",
      traceId: "trace",
      name: text,
      location: Option.none(),
      attributes: [],
    }),
  ]),
  fibers: Effect.succeed([
    {
      id: EffectDebugger.FiberId.make(7),
      current: true,
      interruptible: true,
      interrupted: false,
      children: [],
      firstSeenAt: DateTime.makeUnsafe(0),
      seenFor: Duration.seconds(1),
      span: Option.some(text),
      location: Option.none(),
      attributes: [variable(text)],
    },
  ]),
  children: () => Effect.succeed([]),
  interruptFiber: () => Effect.void,
  pauseOnDefects: Effect.succeed(false),
  setPauseOnDefects: (enabled) => Effect.succeed(enabled),
  takePauseReveal: Effect.succeed({ location: Option.none(), values: defect ? [variable(text)] : [] }),
})

const debugging = (text: string, defect: boolean) =>
  debugOver({
    ...pausedIn(text, defect),
    state: Stream.make(EffectDebugger.DebuggeeState.Paused({ reason: text, location: Option.none() })).pipe(
      Stream.concat(Stream.never),
    ),
  })

const jsonText = (text: string) => jsonLiteral(text).slice(1, -1)

const tracing = (text: string) =>
  Layer.effectDiscard(
    SpanStore.use((store) =>
      store.ingest(
        TracerFixtures.reported(
          TracerFixtures.span({
            spanId: "request",
            name: jsonText(text),
            status: TracerFixtures.succeededBetween("1000", "3501000"),
            attributes: jsonLiteral([[text, text]]),
          }),
        ),
      ),
    ),
  )

const polling = (text: string) =>
  polledMetrics([[counter(text, 7, { [text]: text })]], {
    client: DevToolsDomain.ClientId.make(1),
    every: Duration.millis(500),
  })

/** The server listening on port 34437 with a client per name, numbered from 1, the first one active. */
export const serving = (names: ReadonlyArray<string>) =>
  Layer.effect(
    DevToolsClients,
    Effect.gen(function* () {
      const clients = yield* DevToolsClients
      const connectedAt = yield* DateTime.now

      const apps = yield* Effect.forEach(
        names,
        (text, index) =>
          Schema.decodeEffect(DevToolsDomain.ClientNameFromUrl)(text).pipe(
            Effect.orDie,
            Effect.map((name) => ({ id: DevToolsDomain.ClientId.make(index + 1), name, connectedAt })),
          ),
        { concurrency: 1 },
      )

      return DevToolsClients.of({
        ...clients,
        status: Stream.make(DevToolsDomain.ServerStatus.Listening({ port: 34_437 })).pipe(Stream.concat(Stream.never)),
        clients: Stream.make({ clients: apps, active: Option.map(Array.head(apps), (app) => app.id) }).pipe(
          Stream.concat(Stream.never),
        ),
      })
    }),
  )

type Population = { readonly defect?: boolean | undefined; readonly base?: AppLayer | undefined }

export const populatedApp: {
  (population?: Population): (text: string) => AppLayer
  (text: string, population?: Population): AppLayer
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  (text: string, population: Population = {}): AppLayer => {
    const { defect = true, base = appLayerOn(0) } = population

    return Layer.mergeAll(debugging(text, defect), tracing(text)).pipe(
      Layer.provideMerge(serving([text]).pipe(Layer.provideMerge(polling(text).pipe(Layer.provideMerge(base))))),
    )
  },
)

const surfaceKeys: Record<SurfaceId, string> = {
  clients: "c",
  tracer: "t",
  metrics: "m",
  context: "x",
  "span-stack": "s",
  fibers: "f",
  breakpoints: "b",
}

export const attachToPausedSession = async (setup: TestRendererSetup) => {
  await AppSession.pressLeader(setup)
  await AppSession.press(setup, "d")
  await AppSession.press(setup, "a")
  await AppSession.paste(setup, "ws://127.0.0.1:9229/debuggee")
  await AppSession.press(setup, "RETURN")
  await AppSession.frameShowing(setup, "debug paused")
}

export const attachArmed = async (setup: TestRendererSetup) => {
  await attachToPausedSession(setup)
  await AppSession.pressLeader(setup)
  await AppSession.press(setup, "d")
  await AppSession.press(setup, "e")
}

export const awaitPausedSession = async (setup: TestRendererSetup) => {
  await AppSession.frameShowing(setup, "debug paused")
}

export const showFocused: {
  (surface: SurfaceId): (setup: TestRendererSetup) => Promise<void>
  (setup: TestRendererSetup, surface: SurfaceId): Promise<void>
} = Function.dual(2, async (setup: TestRendererSetup, surface: SurfaceId) => {
  await AppSession.pressLeader(setup)
  await AppSession.press(setup, "p")
  await AppSession.press(setup, surfaceKeys[surface])
})

export const showWaterfall = async (setup: TestRendererSetup) => {
  await AppSession.pressLeader(setup)
  await AppSession.press(setup, "p")
  await AppSession.press(setup, "e")
}
