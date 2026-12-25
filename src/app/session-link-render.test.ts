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
import * as DebuggerDomain from "@efftui/debugger/domain.ts"
import { DevToolsClients, devToolsClientsLayer } from "@efftui/devtools/clients.ts"
import * as RemoteSession from "@efftui/remote/RemoteSession.ts"
import { remoteServices } from "@efftui/remote/layer.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { SessionNotAdopted } from "@efftui/session/error.ts"
import { appConfigTestLayer, remoteAppLayerWith } from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { sessionApi } from "@efftui/testing/session-api.ts"
import { headerRows } from "@efftui/ui/layout-budget.ts"

import packageJson from "#package.json" with { type: "json" }

const sizes = [
  { width: 160, height: 40 },
  { width: 80, height: 24 },
]

const timings = { ...RemoteSession.RemoteTimings.defaultValue(), reconnect: Duration.millis(100) }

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
    endpoint: { apiUrl, password } satisfies RemoteSession.RemoteEndpoint,
    scope: sessionScope,
  }
})

const remoteOver = (
  endpoint: RemoteSession.RemoteEndpoint,
  moved: Ref.Ref<Option.Option<RemoteSession.RemoteEndpoint>>,
  access?: RemoteSession.RemoteAccess,
) =>
  Layer.build(
    remoteServices({ endpoint, relocate: Ref.get(moved), access }).pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Layer.succeed(RemoteSession.RemoteTimings, timings)),
    ),
  )

const appOver = (remote: Context.Context<Layer.Success<ReturnType<typeof remoteServices>>>) =>
  remoteAppLayerWith(Layer.succeedContext(remote), appConfigTestLayer({}))

const connectionOf = (remote: Context.Context<RemoteSession.RemoteSession>) =>
  Context.get(remote, RemoteSession.RemoteSession).connection

const bodyRow = (frame: string) => frame.split("\n")[headerRows]

for (const size of sizes) {
  test(`a session outside the directory is read-only with an adoption hint and write notice, at ${size.width}x${size.height}`, async () => {
    const scope = Scope.makeUnsafe()
    const session = await AppSession.inScope(scope, startedSession(scope))

    await AppSession.inScope(scope, session.writes.startServer(tuiConsumer))

    const remote = await AppSession.inScope(
      scope,
      remoteOver(session.endpoint, Ref.makeUnsafe(Option.none()), (held) =>
        Option.some(SessionNotAdopted.make({ port: held.port, cwd: "/elsewhere", sessionCwd: held.cwd })),
      ),
    )

    const { setup } = await AppSession.mountSession(appOver(remote), { ...size, scope })

    try {
      const frame = await AppSession.frameShowing(setup, "read-only · efftui --adopt")

      console.log(`READ-ONLY SESSION ${size.width}x${size.height}\n${frame}`)
      expect(AppSession.statusRow(setup)).toStartWith(" ● read-only · efftui --adopt · from ")
      expect(frame).toContain("? help")

      await AppSession.pressLeader(setup)
      await AppSession.press(setup, "d")
      await AppSession.press(setup, "g")

      const refused = await AppSession.frameShowing(setup, "The session on port")

      console.log(`REFUSED AGENT-CONTROL WRITE ${size.width}x${size.height}\n${refused}`)
      expect(refused).toContain("read-only · efftui --adopt")
      expect(refused).not.toContain("Server stopped")
    } finally {
      await AppSession.closeSession()
    }
  }, 15_000)

  test(`a lost session shows the reconnect banner until the session is found again, at ${size.width}x${size.height}`, async () => {
    const scope = Scope.makeUnsafe()
    const first = await AppSession.inScope(scope, startedSession(scope))
    const moved = Ref.makeUnsafe(Option.none<RemoteSession.RemoteEndpoint>())
    const remote = await AppSession.inScope(scope, remoteOver(first.endpoint, moved))
    const { setup } = await AppSession.mountSession(appOver(remote), { ...size, scope })

    try {
      await AppSession.frameShowing(setup, "? help")
      expect(setup.captureCharFrame()).not.toContain("session connection lost")

      await AppSession.inScope(scope, Scope.close(first.scope, Exit.void))

      const lost = await AppSession.frameShowing(setup, "session connection lost")

      console.log(`RECONNECT BANNER ${size.width}x${size.height}\n${lost}`)
      expect(bodyRow(lost)).toStartWith(" session connection lost: ")

      const second = await AppSession.inScope(scope, startedSession(scope))

      await AppSession.inScope(scope, Ref.set(moved, Option.some(second.endpoint)))

      const found = await AppSession.frameWithout(setup, "session connection lost", Duration.seconds(5))

      console.log(`RECONNECTED ${size.width}x${size.height}\n${found}`)
      expect(await AppSession.inScope(scope, remote.pipe(connectionOf, SubscriptionRef.get))).toEqual(
        RemoteSession.RemoteConnection.Connected({ instanceId: second.id, version: packageJson.version }),
      )
    } finally {
      await AppSession.closeSession()
    }
  }, 15_000)

  test(`a session another efftui version runs is named in the status line, at ${size.width}x${size.height}`, async () => {
    const scope = Scope.makeUnsafe()
    const session = await AppSession.inScope(scope, startedSession(scope))
    const remote = await AppSession.inScope(scope, remoteOver(session.endpoint, Ref.makeUnsafe(Option.none())))
    const { setup } = await AppSession.mountSession(appOver(remote), { ...size, scope })

    try {
      await AppSession.frameShowing(setup, "? help")
      expect(AppSession.statusRow(setup)).not.toContain("session runs efftui")

      await AppSession.inScope(
        scope,
        SubscriptionRef.set(
          connectionOf(remote),
          RemoteSession.RemoteConnection.Connected({ instanceId: session.id, version: "0.0.1" }),
        ),
      )

      const warned = await AppSession.frameShowing(setup, "session runs efftui 0.0.1")

      console.log(`VERSION WARNING ${size.width}x${size.height}\n${warned}`)
      expect(AppSession.statusRow(setup)).toStartWith(
        ` ● session runs efftui 0.0.1, this is ${packageJson.version}`.slice(0, size.width),
      )
    } finally {
      await AppSession.closeSession()
    }
  }, 15_000)
}

test("a session that only needs a fresh snapshot shows no reconnect banner", async () => {
  const scope = Scope.makeUnsafe()
  const session = await AppSession.inScope(scope, startedSession(scope))
  const remote = await AppSession.inScope(scope, remoteOver(session.endpoint, Ref.makeUnsafe(Option.none())))
  const { setup } = await remote.pipe(appOver, AppSession.mountSession({ width: 120, height: 34, scope }))
  const { connection } = Context.get(remote, RemoteSession.RemoteSession)

  const reconnectingAfter = (reason: RemoteSession.Disconnect) =>
    AppSession.inScope(
      scope,
      SubscriptionRef.set(connection, RemoteSession.RemoteConnection.Reconnecting({ reason, attempt: 1 })),
    )

  await AppSession.frameShowing(setup, "? help")
  await reconnectingAfter(RemoteSession.Disconnect.Ended())
  await AppSession.frameShowing(setup, "session connection lost")
  await reconnectingAfter(RemoteSession.Disconnect.ResyncRequired())

  const resyncing = await AppSession.frameWithout(setup, "session connection lost")

  expect(bodyRow(resyncing)).toContain("┌─ Clients ─")
}, 15_000)

for (const size of sizes) {
  for (const state of ["Listening", "Stopped", "Failed"] as const) {
    test(`server facts initialize before showing ${state} at ${size.width}x${size.height}`, async () => {
      const scope = Scope.makeUnsafe()
      const session = await AppSession.inScope(scope, startedSession(scope))

      if (state === "Listening") {
        await AppSession.inScope(scope, session.writes.startServer(tuiConsumer))
      }

      if (state === "Failed") {
        const owner = await AppSession.inScope(scope, Layer.build(devToolsClientsLayer))
        const clients = Context.get(owner, DevToolsClients)

        await AppSession.inScope(scope, clients.start(0))

        const status = await AppSession.inScope(
          scope,
          clients.status.pipe(Stream.runHead, Effect.map(Option.getOrUndefined)),
        )

        if (status === undefined || !("port" in status)) {
          throw new Error("fixture did not listen")
        }

        await AppSession.inScope(scope, session.clients.start(status.port).pipe(Effect.flip))
      }

      const remote = await AppSession.inScope(scope, remoteOver(session.endpoint, Ref.makeUnsafe(Option.none())))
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
      const { setup } = await AppSession.mountSession(layer, { ...size, scope })

      try {
        const initial = await AppSession.frameShowing(setup, "? help")

        console.log(`HELD FIRST SERVER EVENT ${state} ${size.width}x${size.height}\n${initial}`)
        expect(initial).not.toContain("Server stopped")
        expect(initial).not.toContain("Start it with")
        expect(initial).toContain("Initializing server status")
        await AppSession.inScope(scope, Deferred.succeed(barrier, undefined))

        const label = {
          Listening: "Server listening on port",
          Stopped: "Server stopped",
          Failed: "Error starting server on port",
        }[state]

        const loaded = await AppSession.frameShowing(setup, label)

        console.log(`INITIALIZED ${state} ${size.width}x${size.height}\n${loaded}`)
        expect(loaded).toContain(label)
      } finally {
        await AppSession.closeSession()
      }
    }, 15_000)
  }

  for (const directory of [
    "/home/someone/project-with-a-long-but-normal-name",
    "/projects/" + "long-directory/".repeat(24),
  ]) {
    test(`all status labels survive a ${directory.length}-cell path at ${size.width}x${size.height}`, async () => {
      const scope = Scope.makeUnsafe()
      const session = await AppSession.inScope(scope, startedSession(scope))
      const remote = await AppSession.inScope(scope, remoteOver(session.endpoint, Ref.makeUnsafe(Option.none())))
      const { setup } = await AppSession.mountSession(appOver(remote), { ...size, scope })

      try {
        await AppSession.frameShowing(setup, "? help")
        await AppSession.inScope(
          scope,
          SubscriptionRef.set(
            connectionOf(remote),
            RemoteSession.RemoteConnection.Connected({
              instanceId: session.id,
              version: "0.0.1",
              readOnly: SessionNotAdopted.make({ port: 41_000, cwd: "/foreign", sessionCwd: directory }),
            }),
          ),
        )
        await AppSession.inScope(
          scope,
          SubscriptionRef.set(Context.get(remote, RemoteSession.RemoteSession).debugger, {
            status: {
              state: DebuggerDomain.DebuggerState.cases.Running.make({
                url: "ws://localhost:9229",
                dialect: "Cdp",
                pauseOnDefects: false,
              }),
              attachmentGeneration: DebuggerDomain.AttachmentGeneration.make(1),
              pauseGeneration: DebuggerDomain.PauseGeneration.make(0),
              leaseGeneration: Option.some(DebuggerDomain.LeaseGeneration.make(1)),
              authorityId: Option.none(),
              controller: Option.none(),
              agentControl: false,
              agentControlSetBy: Option.none(),
            },
            change: DebuggerDomain.DebuggerChange.cases.Started.make({}),
          }),
        )
        await AppSession.frameShowing(setup, "debug running")
        await AppSession.press(setup, "?")
        const warned = await AppSession.frameShowing(setup, "read-only")

        console.log(`COMBINED NOTICES ${directory.length} ${size.width}x${size.height}\n${warned}`)
        expect(AppSession.statusRow(setup)).toContain("session runs efftui")
        expect(AppSession.statusRow(setup)).toContain("read-only")
        expect(AppSession.statusRow(setup)).not.toContain("●  │")
        expect(AppSession.statusRow(setup)).toContain("debug running")

        if (size.width === 160) {
          expect(AppSession.statusRow(setup)).toContain(`session runs efftui 0.0.1, this is ${packageJson.version}`)
        }
      } finally {
        await AppSession.closeSession()
      }
    }, 15_000)
  }
}
