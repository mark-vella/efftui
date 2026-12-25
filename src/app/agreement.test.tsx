import { expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Fiber from "effect/Fiber"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Schedule from "effect/Schedule"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as Socket from "effect/socket/Socket"
import { act } from "react"

import { DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import { layerWebSocketConstructor } from "@efftui/devtools/bun-websocket-client.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ServerStatus } from "@efftui/devtools/domain.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { appConfigTestLayer, remoteAppLayerWith } from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { attachableTo, checkoutSession, checkoutUrl } from "@efftui/testing/debug-session.ts"
import { showFocused } from "@efftui/testing/populated-app.ts"
import { InSession, remoteOverSession } from "@efftui/testing/remote-session.ts"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(30).pipe(Duration.toMillis, setDefaultTimeout)

const size = { width: 120, height: 34 }

/** The frames the app draws while `change` runs, one every few turns of the event loop. */
const framesDuring = async <E,>(setup: TestRendererSetup, scope: Scope.Scope, change: Effect.Effect<unknown, E>) => {
  const fiber = await AppSession.inScope(scope, change.pipe(Effect.orDie, Effect.forkIn(scope)))
  const frames = Array.empty<string>()

  await AppSession.stepWhile({
    more: () => fiber.pollUnsafe() === undefined,
    step: async () => {
      await act(async () => {
        await setup.renderOnce()
        frames.push(setup.captureCharFrame())
      })
    },
  })

  await AppSession.inScope(scope, Fiber.join(fiber))

  return frames
}

const embedded = async () => {
  const scope = Scope.makeUnsafe()

  const context = await AppSession.inScope(
    scope,
    Layer.build(attachableTo(checkoutSession).pipe(Layer.provideMerge(Logger.layer([])))),
  )

  const { setup } = await AppSession.mountSession(Layer.succeedContext(context), { ...size, scope })

  await AppSession.frameShowing(setup, "? help")

  return {
    setup,
    scope,
    clients: Context.get(context, DevToolsClients),
    authority: Context.get(context, DebugAuthority),
  }
}

const attached = async () => {
  const scope = Scope.makeUnsafe()
  const session = remoteOverSession({ server: { port: 0 } }).pipe(Layer.provideMerge(Logger.layer([])))
  const context = await AppSession.inScope(scope, Layer.build(session))
  const app = remoteAppLayerWith(Layer.succeedContext(context), appConfigTestLayer({}))
  const { setup } = await AppSession.mountSession(app, { ...size, scope })

  await AppSession.frameShowing(setup, "? help")

  return { setup, scope, clients: Context.get(context, InSession).clients }
}

/** Long enough for the app to draw a few frames. */
const someFrames = Effect.callback<void>((resume) => {
  setImmediate(() => resume(Effect.void))
}).pipe(Effect.repeat({ times: 8 }))

const connected = (port: number, name: string) =>
  Socket.makeWebSocket(`ws://localhost:${port}/?name=${name}`).pipe(
    Effect.flatMap((socket) => socket.reader),
    Effect.provide(layerWebSocketConstructor),
  )

const portOf = (clients: DevToolsClients["Service"]) =>
  clients.status.pipe(
    Stream.filter(ServerStatus.$is("Listening")),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.map((listening) => listening.port),
  )

/** Starts and stops the server, connects two clients and swaps the active one, over and over. */
const clientChurn = Effect.fnUntraced(
  function* (clients: DevToolsClients["Service"]) {
    yield* clients.start(0)

    const port = yield* portOf(clients)

    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* connected(port, "orders")
        yield* someFrames
        yield* connected(port, "billing")

        const view = yield* clients.clients.pipe(
          Stream.filter((shown) => shown.clients.length === 2),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        )

        yield* Effect.forEach(
          Array.flatten(Array.replicate(view.clients, 3)),
          (client) => clients.select(client.id).pipe(Effect.andThen(someFrames)),
          { concurrency: 1, discard: true },
        )
      }),
    )

    yield* clients.stop
    yield* someFrames
  },
  Effect.repeat(Schedule.recurs(12)),
)

const headerFacts = (frame: string) => {
  const [line = ""] = frame.split("\n")

  return {
    server: /server ([a-z]+)/.exec(line)?.[1],
    active: /efftui {2}(\S+) · server/.exec(line)?.[1],
    count: /· (\d+) clients?/.exec(line)?.[1],
  }
}

const serverIn = (frame: string) => {
  const [text = "", state] = /Starting server on port|Server (stopped|listening)|Initializing server/.exec(frame) ?? []

  return state ?? (text.startsWith("Starting") ? "starting" : "initializing")
}

const paneFacts = (frame: string) => ({
  server: serverIn(frame),
  active: / ● (\S+) +#\d+ {2}connected/.exec(frame)?.[1],
  count: `${[...frame.matchAll(/ [●○] \S+ +#\d+ {2}connected/g)].length}`,
})

for (const { where, start } of [
  { where: "in-process", start: embedded },
  { where: "remote", start: attached },
]) {
  test(`the header and the Clients pane name the same server and clients in every frame, ${where}`, async () => {
    const { setup, scope, clients } = await start()
    const frames = await framesDuring(setup, scope, clientChurn(clients))
    const facts = Array.map(frames, (frame) => ({ header: headerFacts(frame), pane: paneFacts(frame) }))

    const apart = Array.filter(
      facts,
      ({ header, pane }) =>
        header.server !== pane.server ||
        header.active !== pane.active ||
        (header.count !== undefined && header.count !== pane.count),
    )

    const seen = Array.dedupe(
      Array.map(facts, ({ pane }) => Array.join([pane.server, pane.active ?? "no client", pane.count], " ")),
    )

    expect(seen.length).toBeGreaterThan(3)
    expect(apart).toEqual([])
  })
}

const attachChurn = Effect.fnUntraced(
  function* (authority: DebugAuthority["Service"]) {
    const { lease } = yield* authority.attach({ consumer: tuiConsumer, lease: Option.none(), url: checkoutUrl })

    yield* someFrames
    yield* authority.detach(Option.some(lease))
    yield* someFrames
  },
  Effect.repeat(Schedule.recurs(25)),
)

const statusFacts = (frame: string) => {
  const line = frame.trimEnd().split("\n").at(-1) ?? ""

  return { session: /● debug ([a-z]+)/.exec(line)?.[1] ?? "none", held: line.includes("● debugger held") }
}

const debugPaneFacts = (frame: string) => {
  const [, state = "unknown"] = /│ *(Paused|Running|Attaching|Detaching|No debug session)/.exec(frame) ?? []

  return {
    session: state === "No debug session" ? "none" : state.toLowerCase(),
    held: frame.includes("holds the debugger"),
  }
}

test("the status line and the debug pane show the same session in every frame", async () => {
  const { setup, scope, authority } = await embedded()

  await showFocused(setup, "context")
  await AppSession.frameShowing(setup, "No debug session")

  const frames = await framesDuring(setup, scope, attachChurn(authority))
  const facts = Array.map(frames, (frame) => ({ status: statusFacts(frame), pane: debugPaneFacts(frame) }))
  const apart = Array.filter(facts, (fact) => !Equal.equals(fact.status, fact.pane))

  expect(Array.dedupe(Array.map(facts, (fact) => fact.pane.session))).toEqual(
    expect.arrayContaining(["none", "paused"]),
  )
  expect(apart).toEqual([])
})

/** What only one view shows while there are no spans. The Waterfall and the Flame have no title until they are measured. */
const viewMarks = [
  "Tree · newest",
  "Operations · by",
  "Heatmap · duration",
  "bars on its own time axis",
  "path of names",
]

const viewFacts = (frame: string) => ({
  header: /view (\d)\/5/.exec(frame)?.[1],
  pane: Array.filter(viewMarks, (mark) => frame.includes(mark)),
})

const factsOf = (view: number) => ({ header: `${view + 1}`, pane: Array.take(Array.drop(viewMarks, view), 1) })

test("the first frame after v shows the view the header names", async () => {
  const { setup } = await embedded()

  await showFocused(setup, "tracer")
  await AppSession.frameShowing(setup, "view 1/5")

  // A timer draws the frames, so the microtasks of the key come first. act() would also finish later work.
  const frames = await AppSession.inOrder(Array.makeBy(10, Function.identity), async () => {
    setup.mockInput.pressKey("v")
    await Promise.resolve()
    await setup.renderOnce()

    return setup.captureCharFrame()
  })

  const oneRound = Array.map([1, 2, 3, 4, 0], factsOf)

  expect(Array.map(frames, viewFacts)).toEqual([...oneRound, ...oneRound])
})
