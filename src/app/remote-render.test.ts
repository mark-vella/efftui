import { expect, test } from "bun:test"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"

import { BunCrypto } from "@effect/platform-bun"
import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import { debugAuthorityWithoutDependenciesLayer } from "@efftui/debugger/DebugAuthority.ts"
import { DebuggeeState, RemoteValue } from "@efftui/debugger/EffectDebugger.ts"
import { ServerStatus } from "@efftui/devtools/domain.ts"
import { frameViews } from "@efftui/metrics/frame.ts"
import { RemoteSession } from "@efftui/remote/RemoteSession.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { appConfigTestLayer, remoteAppLayerWith } from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { checkoutSession } from "@efftui/testing/debug-session.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"
import { attachToPausedSession, showFocused } from "@efftui/testing/populated-app.ts"
import { InSession, remoteOverSession } from "@efftui/testing/remote-session.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"

const display = `${"x".repeat(1100)}\nFULL VALUE AFTER THE AGENT LIMIT`

const authority = debugAuthorityWithoutDependenciesLayer.pipe(
  Layer.provide([
    BunCrypto.layer,
    Layer.succeed(
      CurrentSession,
      CurrentSession.of({
        attach: Effect.fn("CurrentSession.attach")(() =>
          Effect.succeed({
            ...checkoutSession,
            state: Stream.make(DebuggeeState.Paused({ reason: "other", location: Option.none() })).pipe(
              Stream.concat(Stream.never),
            ),
            context: Effect.succeed([{ name: "remote/Complete", value: RemoteValue.Primitive({ display }) }]),
          }),
        ),
        detach: Effect.void,
      }),
    ),
  ]),
)

for (const size of [
  { width: 160, height: 40 },
  { width: 80, height: 24 },
]) {
  test(`populated HTTP-backed Clients, Tracer, Metrics and debugger at ${size.width}x${size.height}`, async () => {
    const scope = Scope.makeUnsafe()
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const context = await AppSession.inScope(scope, Layer.build(remoteOverSession({ server: { port: 0 } }, authority)))
    const local = Context.get(context, InSession)

    await AppSession.inScope(
      scope,
      Effect.gen(function* () {
        const started = yield* local.writes.startServer(tuiConsumer)

        if (!ServerStatus.$is("Listening")(started.result)) {
          return yield* Effect.die("listener failed")
        }

        yield* connectMetricsApp(started.result.port, [counter("remote.requests", 42)], { name: "remote-fixture" })
        yield* local.poller.changes.pipe(
          Stream.filter((state) => frameViews(state.frame).length === 1),
          Stream.runHead,
        )
        yield* local.spans.ingest(
          TracerFixtures.reported(
            TracerFixtures.span({
              spanId: "remote-root",
              name: "Remote.request",
              status: TracerFixtures.succeededBetween("1", "1000001"),
            }),
          ),
        )
      }),
    )

    const layer = remoteAppLayerWith(
      Layer.succeedContext(context),
      appConfigTestLayer({}),
      terminalRecordingLayer(copies),
    )

    const { setup } = await AppSession.mountSession(layer, { ...size, scope })

    try {
      await AppSession.frameShowing(setup, "remote-fixture")
      console.log(`REMOTE CLIENTS ${size.width}x${size.height}\n${setup.captureCharFrame()}`)
      await showFocused(setup, "tracer")
      await AppSession.frameShowing(setup, "Remote.request")
      console.log(`REMOTE TRACER ${size.width}x${size.height}\n${setup.captureCharFrame()}`)
      await showFocused(setup, "metrics")
      await AppSession.frameShowing(setup, "remote.requests")
      console.log(`REMOTE METRICS ${size.width}x${size.height}\n${setup.captureCharFrame()}`)
      await attachToPausedSession(setup)
      await showFocused(setup, "context")
      await AppSession.frameShowing(setup, "remote/Complete")

      const budgeted = await AppSession.inScope(
        scope,
        Context.get(context, RemoteSession).client.debugger.context({ headers: {}, query: {} }),
      )

      expect(budgeted.meta.clippedValues).toBe(1)
      expect(budgeted.variables[0]?.value.display).toHaveLength(1025)

      await AppSession.press(setup, "y")
      await AppSession.frameShowing(setup, "Copied")
      expect(Ref.getUnsafe(copies)).toContain(display)
      await AppSession.press(setup, "TAB")

      await AppSession.stepWhile({
        more: () => !setup.captureCharFrame().includes("FULL VALUE AFTER THE AGENT LIMIT"),
        step: () => AppSession.press(setup, "j"),
        maxSteps: 70,
      })

      expect(setup.captureCharFrame()).toContain("FULL VALUE AFTER THE AGENT LIMIT")
      console.log(`REMOTE CONTEXT FULL VALUE ${size.width}x${size.height}\n${setup.captureCharFrame()}`)
    } finally {
      await AppSession.closeSession()
    }
  }, 15_000)
}
