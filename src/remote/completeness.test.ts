import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as String from "effect/String"

import { DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import { ServerStatus } from "@efftui/devtools/domain.ts"
import { frameViews } from "@efftui/metrics/frame.ts"
import * as MetricsPoller from "@efftui/metrics/poller.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import * as DebugSessions from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"
import { InSession, remoteOverSession } from "@efftui/testing/remote-session.ts"

const it = testEffect(remoteOverSession({ server: { port: 0 } }))

it.live("refresh returns every series and the paused client's original snapshot", () =>
  Effect.gen(function* () {
    const local = yield* InSession
    const poller = yield* MetricsPoller.MetricsPoller
    const started = yield* SessionWrites.use((writes) => writes.startServer(tuiConsumer))

    expect(ServerStatus.$is("Listening")(started.result)).toBe(true)

    if (!ServerStatus.$is("Listening")(started.result)) {
      return
    }

    yield* connectMetricsApp(
      started.result.port,
      Array.map(Array.range(1, 150), (n) => counter(`requests.${n}`, n)),
    )

    const clients = yield* local.clients.clients.pipe(
      Stream.filter((view) => Option.isSome(view.active)),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
    )

    const id = yield* Effect.fromOption(clients.active)
    const recorded = yield* poller.refresh(id)

    expect(MetricsPoller.Refreshed.$is("Recorded")(recorded)).toBe(true)

    if (MetricsPoller.Refreshed.$is("Recorded")(recorded)) {
      expect(frameViews(recorded.polled.frame)).toHaveLength(150)
    }

    yield* poller.pause
    const paused = yield* poller.refresh(id)
    const inProcess = yield* local.poller.refresh(id)

    expect(MetricsPoller.Refreshed.$is("Unrecorded")(paused)).toBe(true)
    expect(MetricsPoller.Refreshed.$is("Unrecorded")(inProcess)).toBe(true)

    if (MetricsPoller.Refreshed.$is("Unrecorded")(paused) && MetricsPoller.Refreshed.$is("Unrecorded")(inProcess)) {
      expect(paused.snapshot.snapshot).toEqual(inProcess.snapshot.snapshot)
      expect(paused.snapshot.snapshot.metrics).toHaveLength(150)
    }
  }),
)

const display = `${String.repeat("x", 2048)}\n"雪\\TAIL`

const variables = Array.makeBy(300, (n) => ({
  name: `variable-${n}`,
  value: EffectDebugger.RemoteValue.Primitive({ display }),
}))

const longFibers = Function.pipe(
  DebugSessions.checkoutFibers,
  Array.take(1),
  Array.map((fiber) => ({
    ...fiber,
    attributes: variables,
    span: Option.some(display),
  })),
)

for (const { where, through } of DebugSessions.debugLayers) {
  const captures = testEffect(
    DebugSessions.attachedTo(
      {
        ...DebugSessions.checkoutSession,
        context: Effect.succeed(variables),
        spanStack: Effect.succeed([
          EffectDebugger.SpanFrame.Span({
            spanId: "complete",
            traceId: "complete",
            name: display,
            location: Option.none(),
            attributes: variables,
          }),
        ]),
        fibers: Effect.succeed(longFibers),
        takePauseReveal: Effect.succeed({ location: Option.none(), values: variables }),
        children: () => Effect.succeed(variables),
      },
      {},
      through,
    ),
  )

  captures.live(`${where} captures preserve long values and lists beyond the response byte budget`, () =>
    Effect.gen(function* () {
      const authority = yield* DebugAuthority
      yield* authority.changes.pipe(
        Stream.filter((update) => update.status.pauseGeneration > 0),
        Stream.runHead,
      )
      const context = yield* authority.context(Option.none())
      const reveal = yield* authority.reveal(Option.none())
      const stack = yield* authority.spanStack(Option.none())
      const fibers = yield* authority.fibers(Option.none())

      const children = yield* authority.children({
        lease: Option.none(),
        objectId: EffectDebugger.RemoteObjectId.make("complete"),
        pauseGeneration: context.pauseGeneration,
      })

      expect(context.value).toEqual(variables)
      expect(reveal.value.values).toEqual(variables)
      expect(children).toEqual(variables)
      expect(stack.value).toEqual([
        EffectDebugger.SpanFrame.Span({
          spanId: "complete",
          traceId: "complete",
          name: display,
          location: Option.none(),
          attributes: variables,
        }),
      ])
      expect(fibers.value).toEqual(longFibers)
    }),
  )
}

it.live("refresh of a non-active client returns its original unrecorded snapshot", () =>
  Effect.gen(function* () {
    const local = yield* InSession
    const poller = yield* MetricsPoller.MetricsPoller
    const started = yield* local.writes.startServer(tuiConsumer)

    if (!ServerStatus.$is("Listening")(started.result)) {
      return yield* Effect.die("listener failed")
    }

    yield* connectMetricsApp(started.result.port, [counter("active", 1)], { name: "first" })
    yield* local.clients.clients.pipe(
      Stream.filter((view) => view.clients.length === 1),
      Stream.runHead,
    )
    yield* connectMetricsApp(started.result.port, [counter("other", 7)], { name: "other" })

    const clients = yield* local.clients.clients.pipe(
      Stream.filter((view) => view.clients.length === 2),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
    )

    const target = yield* Array.get(clients.clients, 1).pipe(Effect.fromOption)
    const remote = yield* poller.refresh(target.id)
    const original = yield* local.poller.refresh(target.id)

    expect(MetricsPoller.Refreshed.$is("Unrecorded")(remote)).toBe(true)

    if (MetricsPoller.Refreshed.$is("Unrecorded")(remote) && MetricsPoller.Refreshed.$is("Unrecorded")(original)) {
      expect(remote.snapshot.snapshot).toEqual(original.snapshot.snapshot)
    }
  }),
)

const delayed = testEffect(
  remoteOverSession({ server: { port: 0 } }).pipe(
    Layer.provide(Layer.succeed(MetricsPoller.MetricsRequestTimeout, Duration.millis(50))),
  ),
)

delayed.live("a late metrics reply completes both refresh callers without another MetricsRequest", () =>
  Effect.gen(function* () {
    const local = yield* InSession
    const poller = yield* MetricsPoller.MetricsPoller
    const started = yield* local.writes.startServer(tuiConsumer)

    if (!ServerStatus.$is("Listening")(started.result)) {
      return yield* Effect.die("listener failed")
    }

    const app = yield* connectMetricsApp(started.result.port, [counter("late", 42)], { unanswered: [1] })

    const clients = yield* local.clients.clients.pipe(
      Stream.filter((view) => Option.isSome(view.active)),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
    )

    const target = yield* Effect.fromOption(clients.active)
    yield* app.requested(1)
    yield* local.poller.changes.pipe(
      Stream.filter((polled) => PollingStatus.guards.Stalled(polled.status)),
      Stream.runHead,
    )
    yield* app.send.pipe(Effect.delay("100 millis"), Effect.forkScoped)

    const [remote, original] = yield* Effect.all([poller.refresh(target), local.poller.refresh(target)], {
      concurrency: "unbounded",
    })

    const requests = yield* app.requests
    expect(remote).toEqual(original)
    expect(MetricsPoller.Refreshed.$is("Recorded")(remote)).toBe(true)
    expect(requests).toBe(1)
  }),
)
