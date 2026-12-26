import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"

import { DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ServerStatus } from "@efftui/devtools/domain.ts"
import { frameViews } from "@efftui/metrics/frame.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { SessionRevision } from "@efftui/session/writes.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"
import { InSession, remoteOverSession } from "@efftui/testing/remote-session.ts"

const it = testEffect(remoteOverSession({ server: { port: 0 } }))

const tui = { kind: "tui", name: "efftui" } as const

const agent = { kind: "agent", name: "claude" } as const

const listeningPort = DevToolsClients.use((clients) =>
  clients.status.pipe(Stream.filter(ServerStatus.$is("Listening")), Stream.runHead, Effect.flatMap(Effect.fromOption)),
).pipe(Effect.map(({ port }) => port))

const sessionStatusLabel = InSession.use(({ clients }) =>
  clients.status.pipe(
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.map(
      ServerStatus.$match({
        Stopped: () => "stopped",
        Starting: () => "starting",
        Listening: () => "listening",
        Failed: () => "failed",
      }),
    ),
  ),
)

describe("the remote collection services", () => {
  it.live("show every series the session's active client reports, past the agent budget", () =>
    Effect.gen(function* () {
      yield* SessionWrites.use((writes) => writes.startServer(tui))

      const port = yield* listeningPort

      yield* connectMetricsApp(
        port,
        Array.map(Array.range(1, 150), (n) => counter(`requests.${n}`, n)),
      )

      const views = yield* MetricsPoller.use((poller) =>
        poller.changes.pipe(
          Stream.map(({ frame }) => frameViews(frame).length),
          Stream.filter((count) => count > 0),
          Stream.runHead,
          Effect.timeout("5 seconds"),
        ),
      )

      expect(views).toEqual(Option.some(150))
    }),
  )

  it.live("stop and toggle the session's DevTools listener as the session's writes do", () =>
    Effect.gen(function* () {
      const writes = yield* SessionWrites

      const started = yield* writes.toggleServer(tui)
      const afterStart = yield* sessionStatusLabel
      const stopped = yield* writes.stopServer(tui)
      const afterStop = yield* sessionStatusLabel

      expect([ServerStatus.$is("Listening")(started.result), afterStart]).toEqual([true, "listening"])
      expect([stopped.result, afterStop]).toEqual([ServerStatus.Stopped(), "stopped"])
      expect(stopped.revision).toBe(SessionRevision.make(started.revision + 1))
    }),
  )

  it.live("let the TUI turn agent control on in the session, and refuse an agent", () =>
    Effect.gen(function* () {
      const authority = yield* DebugAuthority

      yield* authority.setAgentControl({ enabled: true, by: tui })

      const turnedOn = yield* InSession.use((session) => session.authority.status)
      const refused = yield* authority.setAgentControl({ enabled: false, by: agent }).pipe(Effect.exit)
      const afterRefusal = yield* InSession.use((session) => session.authority.status)

      expect(turnedOn.agentControl).toBe(true)
      expect(Exit.isFailure(refused)).toBe(true)
      expect(afterRefusal.agentControl).toBe(true)
    }),
  )
})
