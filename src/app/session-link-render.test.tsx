import { expect, test } from "bun:test"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import * as FetchHttpClient from "effect/http/FetchHttpClient"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import {
  AttachmentGeneration,
  DebuggerChange,
  DebuggerState,
  LeaseGeneration,
  PauseGeneration,
} from "@efftui/debugger/domain.ts"
import { DevToolsClients, devToolsClientsLayer } from "@efftui/devtools/clients.ts"
import { RemoteConnection, RemoteSession, RemoteTimings } from "@efftui/remote/RemoteSession.ts"
import type { RemoteAccess, RemoteEndpoint } from "@efftui/remote/RemoteSession.ts"
import { remoteServices } from "@efftui/remote/layer.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { SessionNotAdopted } from "@efftui/session/error.ts"
import { appConfigTestLayer, remoteAppLayerWith } from "@efftui/testing/app-layer.ts"
import {
  closeSession,
  frameShowing,
  frameWithout,
  inScope,
  mountSession,
  pressLeader,
  press,
  statusRow,
} from "@efftui/testing/app-session.ts"
import { sessionApi } from "@efftui/testing/session-api.ts"
import { headerRows } from "@efftui/ui/layout-budget.ts"

import packageJson from "#package.json" with { type: "json" }

const sizes = [
  { width: 160, height: 40 },
  { width: 80, height: 24 },
]

const timings = { ...RemoteTimings.defaultValue(), reconnect: Duration.millis(100) }

const startedSession = Effect.fnUntraced(function* (scope: Scope.Scope) {
  const sessionScope = yield* Scope.fork(scope)
  const stateHome = yield* Config.String("XDG_STATE_HOME")

  const context = yield* Layer.build(
    sessionApi({ server: { port: 0 } }, { XDG_STATE_HOME: stateHome }).pipe(
      Layer.provide([BunServices.layer, BunCrypto.layer]),
    ),
  ).pipe(Scope.provide(sessionScope))

  const { id, apiUrl, password } = Context.get(context, SessionEndpoint)

  return {
    writes: Context.get(context, SessionWrites),
    clients: Context.get(context, DevToolsClients),
    id,
    endpoint: { apiUrl, password } satisfies RemoteEndpoint,
    scope: sessionScope,
  }
})

const remoteOver = (endpoint: RemoteEndpoint, moved: Ref.Ref<Option.Option<RemoteEndpoint>>, access?: RemoteAccess) =>
  Layer.build(
    remoteServices(endpoint, Ref.get(moved), access).pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Layer.succeed(RemoteTimings, timings)),
    ),
  )

const appOver = (remote: Context.Context<Layer.Success<ReturnType<typeof remoteServices>>>) =>
  remoteAppLayerWith(Layer.succeedContext(remote), appConfigTestLayer({}))

const connectionOf = (remote: Context.Context<RemoteSession>) => Context.get(remote, RemoteSession).connection

const bodyRow = (frame: string) => frame.split("\n")[headerRows]

for (const size of sizes) {
  test(`a session outside the directory is read-only with an adoption hint and write notice, at ${size.width}x${size.height}`, async () => {
    const scope = Scope.makeUnsafe()
    const session = await inScope(scope, startedSession(scope))

    await inScope(scope, session.writes.startServer(tuiConsumer))

    const remote = await inScope(
      scope,
      remoteOver(session.endpoint, Ref.makeUnsafe(Option.none()), ({ port, cwd: sessionCwd }) =>
        Option.some(SessionNotAdopted.make({ port, cwd: "/elsewhere", sessionCwd })),
      ),
    )

    const { setup } = await mountSession(appOver(remote), { ...size, scope })

    try {
      const frame = await frameShowing(setup, "read-only · efftui --adopt")

      console.log(`READ-ONLY SESSION ${size.width}x${size.height}\n${frame}`)
      expect(statusRow(setup)).toStartWith(" ● read-only · efftui --adopt · from ")
      expect(frame).toContain("? help")

      await pressLeader(setup)
      await press(setup, "d")
      await press(setup, "g")

      const refused = await frameShowing(setup, "The session on port")

      console.log(`REFUSED AGENT-CONTROL WRITE ${size.width}x${size.height}\n${refused}`)
      expect(refused).toContain("read-only · efftui --adopt")
      expect(refused).not.toContain("Server stopped")
    } finally {
      await closeSession()
    }
  }, 15_000)

  test(`a lost session shows the reconnect banner until the session is found again, at ${size.width}x${size.height}`, async () => {
    const scope = Scope.makeUnsafe()
    const first = await inScope(scope, startedSession(scope))
    const moved = Ref.makeUnsafe(Option.none<RemoteEndpoint>())
    const remote = await inScope(scope, remoteOver(first.endpoint, moved))
    const { setup } = await mountSession(appOver(remote), { ...size, scope })

    try {
      await frameShowing(setup, "? help")
      expect(setup.captureCharFrame()).not.toContain("session connection lost")

      await inScope(scope, Scope.close(first.scope, Exit.void))

      const lost = await frameShowing(setup, "session connection lost")

      console.log(`RECONNECT BANNER ${size.width}x${size.height}\n${lost}`)
      expect(bodyRow(lost)).toStartWith(" session connection lost: ")

      const second = await inScope(scope, startedSession(scope))

      await inScope(scope, Ref.set(moved, Option.some(second.endpoint)))

      const found = await frameWithout(setup, "session connection lost", Duration.seconds(5))

      console.log(`RECONNECTED ${size.width}x${size.height}\n${found}`)
      expect(await inScope(scope, remote.pipe(connectionOf, SubscriptionRef.get))).toEqual(
        RemoteConnection.Connected({ instanceId: second.id, version: packageJson.version }),
      )
    } finally {
      await closeSession()
    }
  }, 15_000)

  test(`a session another efftui version runs is named in the status line, at ${size.width}x${size.height}`, async () => {
    const scope = Scope.makeUnsafe()
    const session = await inScope(scope, startedSession(scope))
    const remote = await inScope(scope, remoteOver(session.endpoint, Ref.makeUnsafe(Option.none())))
    const { setup } = await mountSession(appOver(remote), { ...size, scope })

    try {
      await frameShowing(setup, "? help")
      expect(statusRow(setup)).not.toContain("session runs efftui")

      await inScope(
        scope,
        SubscriptionRef.set(
          connectionOf(remote),
          RemoteConnection.Connected({ instanceId: session.id, version: "0.0.1" }),
        ),
      )

      const warned = await frameShowing(setup, "session runs efftui 0.0.1")

      console.log(`VERSION WARNING ${size.width}x${size.height}\n${warned}`)
      expect(statusRow(setup)).toStartWith(
        ` ● session runs efftui 0.0.1, this is ${packageJson.version}`.slice(0, size.width),
      )
    } finally {
      await closeSession()
    }
  }, 15_000)
}

for (const size of sizes) {
  for (const state of ["Listening", "Stopped", "Failed"] as const) {
    test(`server facts initialize before showing ${state} at ${size.width}x${size.height}`, async () => {
      const scope = Scope.makeUnsafe()
      const session = await inScope(scope, startedSession(scope))

      if (state === "Listening") {
        await inScope(scope, session.writes.startServer(tuiConsumer))
      }

      if (state === "Failed") {
        const owner = await inScope(scope, Layer.build(devToolsClientsLayer))
        const clients = Context.get(owner, DevToolsClients)

        await inScope(scope, clients.start(0))

        const listening = await inScope(scope, Stream.runHead(clients.status))

        if (Option.isNone(listening) || !("port" in listening.value)) {
          throw new Error("fixture did not listen")
        }

        await inScope(scope, session.clients.start(listening.value.port).pipe(Effect.ignore))
      }

      const remote = await inScope(scope, remoteOver(session.endpoint, Ref.makeUnsafe(Option.none())))
      const barrier = Deferred.makeUnsafe<void>()
      const remoteClients = Context.get(remote, DevToolsClients)

      const delayed = Layer.succeed(
        DevToolsClients,
        DevToolsClients.of({
          ...remoteClients,
          status: barrier.pipe(
            Deferred.await,
            Stream.fromEffect,
            Stream.flatMap(() => remoteClients.status),
          ),
        }),
      )

      const heldRemote = remote.pipe(Layer.succeedContext, Layer.merge(delayed))
      const layer = remoteAppLayerWith(heldRemote, appConfigTestLayer({}))
      const { setup } = await mountSession(layer, { ...size, scope })

      try {
        const initial = await frameShowing(setup, "? help")

        console.log(`HELD FIRST SERVER EVENT ${state} ${size.width}x${size.height}\n${initial}`)
        expect(initial).not.toContain("Server stopped")
        expect(initial).not.toContain("Start it with")
        expect(initial).toContain("Initializing server status")
        await inScope(scope, Deferred.succeed(barrier, undefined))

        const label = {
          Listening: "Server listening on port",
          Stopped: "Server stopped",
          Failed: "Error starting server on port",
        }[state]

        const loaded = await frameShowing(setup, label)

        console.log(`INITIALIZED ${state} ${size.width}x${size.height}\n${loaded}`)
        expect(loaded).toContain(label)
      } finally {
        await closeSession()
      }
    }, 15_000)
  }

  for (const directory of [
    "/home/someone/project-with-a-long-but-normal-name",
    "/projects/" + "long-directory/".repeat(24),
  ]) {
    test(`all status labels survive a ${directory.length}-cell path at ${size.width}x${size.height}`, async () => {
      const scope = Scope.makeUnsafe()
      const session = await inScope(scope, startedSession(scope))
      const remote = await inScope(scope, remoteOver(session.endpoint, Ref.makeUnsafe(Option.none())))
      const { setup } = await mountSession(appOver(remote), { ...size, scope })

      try {
        await frameShowing(setup, "? help")
        await inScope(
          scope,
          SubscriptionRef.set(
            connectionOf(remote),
            RemoteConnection.Connected({
              instanceId: session.id,
              version: "0.0.1",
              readOnly: SessionNotAdopted.make({ port: 41_000, cwd: "/foreign", sessionCwd: directory }),
            }),
          ),
        )
        await inScope(
          scope,
          SubscriptionRef.set(Context.get(remote, RemoteSession).debugger, {
            status: {
              state: DebuggerState.cases.Running.make({
                url: "ws://localhost:9229",
                dialect: "Cdp",
                pauseOnDefects: false,
              }),
              attachmentGeneration: AttachmentGeneration.make(1),
              pauseGeneration: PauseGeneration.make(0),
              leaseGeneration: Option.some(LeaseGeneration.make(1)),
              authorityId: Option.none(),
              controller: Option.none(),
              agentControl: false,
              agentControlSetBy: Option.none(),
            },
            change: DebuggerChange.cases.Started.make({}),
          }),
        )
        await frameShowing(setup, "debug running")
        await press(setup, "?")
        const warned = await frameShowing(setup, "read-only")

        console.log(`COMBINED NOTICES ${directory.length} ${size.width}x${size.height}\n${warned}`)
        expect(statusRow(setup)).toContain("session runs efftui")
        expect(statusRow(setup)).toContain("read-only")
        expect(statusRow(setup)).not.toContain("●  │")
        expect(statusRow(setup)).toContain("debug running")

        if (size.width === 160) {
          expect(statusRow(setup)).toContain(`session runs efftui 0.0.1, this is ${packageJson.version}`)
        }
      } finally {
        await closeSession()
      }
    }, 15_000)
  }
}
