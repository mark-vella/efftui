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
import { closeSession, frameShowing, inScope, mountSession, press, stepWhile } from "@efftui/testing/app-session.ts"
import { checkoutSession } from "@efftui/testing/debug-session.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"
import { attachToPausedSession, showFocused } from "@efftui/testing/populated-app.ts"
import { InSession, remoteOverSession } from "@efftui/testing/remote-session.ts"
import { reported, span, succeededBetween } from "@efftui/tracer/fixtures.ts"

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
    const context = await inScope(scope, Layer.build(remoteOverSession({ server: { port: 0 } }, authority)))
    const local = Context.get(context, InSession)

    await inScope(
      scope,
      Effect.gen(function* () {
        const started = yield* local.writes.startServer(tuiConsumer)

        if (!ServerStatus.$is("Listening")(started.result)) {
          return yield* Effect.die("listener failed")
        }

        yield* connectMetricsApp(started.result.port, [counter("remote.requests", 42)], { name: "remote-fixture" })
        yield* local.poller.changes.pipe(
          Stream.filter(({ frame }) => frameViews(frame).length === 1),
          Stream.runHead,
        )
        yield* local.spans.ingest(
          reported(span({ spanId: "remote-root", name: "Remote.request", status: succeededBetween("1", "1000001") })),
        )
      }),
    )

    const layer = remoteAppLayerWith(
      Layer.succeedContext(context),
      appConfigTestLayer({}),
      terminalRecordingLayer(copies),
    )

    const { setup } = await mountSession(layer, { ...size, scope })

    try {
      await frameShowing(setup, "remote-fixture")
      console.log(`REMOTE CLIENTS ${size.width}x${size.height}\n${setup.captureCharFrame()}`)
      await showFocused(setup, "tracer")
      await frameShowing(setup, "Remote.request")
      console.log(`REMOTE TRACER ${size.width}x${size.height}\n${setup.captureCharFrame()}`)
      await showFocused(setup, "metrics")
      await frameShowing(setup, "remote.requests")
      console.log(`REMOTE METRICS ${size.width}x${size.height}\n${setup.captureCharFrame()}`)
      await attachToPausedSession(setup)
      await showFocused(setup, "context")
      await frameShowing(setup, "remote/Complete")

      const budgeted = await inScope(
        scope,
        Context.get(context, RemoteSession).client.debugger.context({ headers: {}, query: {} }),
      )

      expect(budgeted.meta.clippedValues).toBe(1)
      expect(budgeted.variables[0]?.value.display).toHaveLength(1025)

      await press(setup, "y")
      await frameShowing(setup, "Copied")
      expect(Ref.getUnsafe(copies)).toContain(display)
      await press(setup, "TAB")

      await stepWhile({
        more: () => !setup.captureCharFrame().includes("FULL VALUE AFTER THE AGENT LIMIT"),
        step: () => press(setup, "j"),
        maxSteps: 70,
      })

      expect(setup.captureCharFrame()).toContain("FULL VALUE AFTER THE AGENT LIMIT")
      console.log(`REMOTE CONTEXT FULL VALUE ${size.width}x${size.height}\n${setup.captureCharFrame()}`)
    } finally {
      await closeSession()
    }
  }, 15_000)
}
