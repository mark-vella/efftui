import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Fiber from "effect/Fiber"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import * as DevTools from "effect/devtools/DevTools"
import * as Socket from "effect/socket/Socket"
import * as SocketServer from "effect/socket/SocketServer"

import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import * as InspectorClient from "@efftui/debugger/InspectorClient.ts"
import { spawnInspectable } from "@efftui/debugger/fixtures/inspectable-process.ts"
import { demo } from "@efftui/demo/program.ts"
import { layerWebSocketConstructor } from "@efftui/devtools/bun-websocket-client.ts"
import * as BunWebSocketServer from "@efftui/devtools/bun-websocket-server.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import * as DevToolsDomain from "@efftui/devtools/domain.ts"
import { appLayerOn } from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { attachedTo, debugThrough } from "@efftui/testing/debug-session.ts"
import { framedRowsIn } from "@efftui/testing/frames.ts"
import { pickFreePort } from "@efftui/testing/free-port.ts"
import * as MetricsApp from "@efftui/testing/metrics-app.ts"
import { sendRawSpans } from "@efftui/testing/raw-client.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"
import { TextAttributes } from "@opentui/core"
import type { RGBA } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

import type { AppLayer } from "./runtime.ts"

type Rgba = ReturnType<RGBA["toInts"]>

type Key = Parameters<TestRendererSetup["mockInput"]["pressKey"]>[0]

const activeBorder: Rgba = [122, 162, 247, 255]

const idleBorder: Rgba = [54, 57, 77, 255]

const PollBound = Duration.seconds(3)

const DebuggeeBound = Duration.seconds(10)

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const pollDeadline = () => DateTime.addDuration(DateTime.nowUnsafe(), PollBound)

const debuggeeDeadline = () => DateTime.addDuration(DateTime.nowUnsafe(), DebuggeeBound)

const nextFrame = async (setup: TestRendererSetup) => {
  await AppSession.letTimePass(Duration.millis(5))
  await setup.renderOnce()

  return AppSession.settledFrame(setup)
}

const frameWhere = async (
  setup: TestRendererSetup,
  predicate: (frame: string) => boolean,
  deadline = pollDeadline(),
): Promise<string> => {
  const frame = await AppSession.settledFrame(setup)

  if (predicate(frame) || DateTime.isPastUnsafe(deadline)) {
    expect(frame).toSatisfy(predicate)

    return frame
  }

  await nextFrame(setup)

  return frameWhere(setup, predicate, deadline)
}

const settle = async (setup: TestRendererSetup, unchangedPolls = 0, deadline = pollDeadline()): Promise<void> => {
  const before = await AppSession.settledFrame(setup)
  const after = await nextFrame(setup)
  const unchanged = after === before ? unchangedPolls + 1 : 0

  expect(DateTime.isPastUnsafe(deadline)).toBe(false)

  if (unchanged < 3) {
    await settle(setup, unchanged, deadline)
  }
}

type StartOptions = {
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly layer?: AppLayer | undefined
  readonly scope?: Scope.Closeable | undefined
}

const startApp = async (options: StartOptions = {}) => {
  const { width = 140, height = 24, layer = appLayerOn(0), scope = Scope.makeUnsafe() } = options
  const session = await AppSession.mountSession(layer, { width, height, scope })

  await settle(session.setup)

  return session
}

const press = async (
  setup: TestRendererSetup,
  key: Key,
  modifiers: { readonly ctrl?: boolean; readonly shift?: boolean } = {},
) => {
  setup.mockInput.pressKey(key, modifiers)
  await settle(setup)
}

const pressEach = (
  setup: TestRendererSetup,
  keys: Iterable<Key>,
  modifiers: { readonly ctrl?: boolean; readonly shift?: boolean } = {},
) => AppSession.inOrder(keys, (key) => press(setup, key, modifiers))

const pressLeader = (setup: TestRendererSetup) => press(setup, "x", { ctrl: true })

const pressEscape = (setup: TestRendererSetup) => press(setup, "ESCAPE")

const framedPaneRows = async (setup: TestRendererSetup, title: string) =>
  framedRowsIn(await AppSession.settledFrame(setup), title)

const frameRows = async (setup: TestRendererSetup) => String.split(await AppSession.settledFrame(setup), "\n")

const headerRows = 4

const titleRow = async (setup: TestRendererSetup) => (await frameRows(setup))[headerRows]

const paneContent = (row: string) =>
  Option.liftPredicate(row, (candidate) => candidate.startsWith("│")).pipe(
    Option.map((inside) => (inside.split("││")[0] ?? "").slice(2).replace(/\s*│?$/, "")),
  )

const statusRow = async (setup: TestRendererSetup) =>
  (await AppSession.settledFrame(setup)).trimEnd().split("\n").at(-1)

const appStatusRowIn = (frame: string) => frame.split("\n")[0]?.trimEnd()

const appStatusRow = async (setup: TestRendererSetup) => appStatusRowIn(await AppSession.settledFrame(setup))

const noticeRow = async (setup: TestRendererSetup) =>
  (await AppSession.settledFrame(setup)).trimEnd().split("\n").at(-2)?.trimEnd()

const showing = (text: string) => (frame: string) => frame.includes(text)

const listeningPort = async (setup: TestRendererSetup) => {
  await frameWhere(setup, showing("server listening on :"))

  return Number(/server listening on :(\d+)/.exec((await appStatusRow(setup)) ?? "")?.[1])
}

const paneRow = async (setup: TestRendererSetup, text: string) =>
  Function.pipe(
    await frameRows(setup),
    Array.map(paneContent),
    Array.getSomes,
    Array.findFirst((content) => content.includes(text)),
  )

const connectApp = (
  scope: Scope.Scope,
  app: { readonly port: number; readonly name: string; readonly program?: Effect.Effect<void> | undefined },
) => {
  const { port, name, program = demo } = app

  return AppSession.inScope(
    scope,
    program.pipe(
      Effect.provide([DevTools.layer(`ws://localhost:${port}/?name=${name}`), Logger.layer([])]),
      Effect.forkScoped,
    ),
  )
}

const oneSpanThenIdle = Effect.void.pipe(Effect.withSpan("checkout"), Effect.andThen(Effect.never))

const nanosNow = () => BigInt(DateTime.toEpochMillis(DateTime.nowUnsafe())) * 1_000_000n

const connectRawApp = (port: number, name: string) =>
  Socket.makeWebSocket(`ws://localhost:${port}/?name=${name}`).pipe(
    Effect.flatMap((socket) => socket.reader),
    Effect.provide(layerWebSocketConstructor),
  )

const closeCodeOf = (error: Socket.SocketError) =>
  Match.value(error.reason).pipe(
    Match.tag("SocketCloseError", (reason) => Option.some(reason.code)),
    Match.orElse(() => Option.none<number>()),
  )

const startServerFromPane = async (setup: TestRendererSetup) => {
  await press(setup, "s")

  return await listeningPort(setup)
}

const framedRows = async (setup: TestRendererSetup, title: string) => {
  const rows = await frameRows(setup)
  const top = rows.findIndex((row) => row.startsWith(`┌─ ${title} `))

  return Function.pipe(
    rows,
    Array.drop(top + 1),
    Array.takeWhile((row) => row.startsWith("│")),
    Array.map((row) => row.slice(2).replace(/ *│$/, "")),
  )
}

const stackedDetailsRows = (setup: TestRendererSetup) => framedRows(setup, "Selected client")

const stackedClientsRows = (setup: TestRendererSetup) => framedRows(setup, "Clients")

const connectAppsInTurn = async (
  setup: TestRendererSetup,
  apps: { readonly scope: Scope.Scope; readonly port: number; readonly names: ReadonlyArray<string> },
) => {
  const { scope, port, names } = apps

  await AppSession.inOrder(names, async (name, index) => {
    await connectApp(scope, { port, name })
    await frameWhere(setup, (frame) => new RegExp(` · ${index + 1} clients?( ·|$)`).test(appStatusRowIn(frame) ?? ""))
  })
}

const failToStartOnHeldPort = async (width: number) => {
  const held = Scope.makeUnsafe()
  const occupied = await AppSession.inScope(held, BunWebSocketServer.make(0))
  const port = occupied.address.port
  const { setup } = await startApp({ width, height: 24, layer: appLayerOn(port), scope: held })

  await press(setup, "s")
  await frameWhere(setup, showing("server failed on"))

  return { setup, port }
}

const appsNamed = (count: number) => Array.makeBy(count, (index) => `app-${index + 1}`)

const twelveApps = appsNamed(12)

const hundredApps = appsNamed(100)

const portInUse = (port: number) =>
  Cause.fail(
    new SocketServer.SocketServerError({
      reason: new SocketServer.SocketServerOpenError({
        cause: new Error(`Failed to start server. Is port ${port} in use?`),
      }),
    }),
  )

const serving = (status: DevToolsDomain.ServerStatus, appNames: ReadonlyArray<string> = []): AppLayer =>
  Layer.effect(
    DevToolsClients,
    Effect.gen(function* () {
      const clients = yield* DevToolsClients
      const connectedAt = yield* DateTime.now

      const apps = Array.map(appNames, (name, index) => ({
        id: DevToolsDomain.ClientId.make(index + 1),
        name: DevToolsDomain.ClientName.make(name),
        connectedAt,
      }))

      return DevToolsClients.of({
        ...clients,
        status: Stream.make(status).pipe(Stream.concat(Stream.never)),
        clients: Stream.make({ clients: apps, active: Option.map(Array.head(apps), (app) => app.id) }).pipe(
          Stream.concat(Stream.never),
        ),
      })
    }),
  ).pipe(Layer.provideMerge(appLayerOn(0)))

const withSpans = (messages: ReadonlyArray<SpanTree.Telemetry>): AppLayer =>
  Layer.effectDiscard(
    SpanStore.use((store) =>
      Effect.forEach(messages, (message) => store.ingest(TracerFixtures.reported(message)), {
        concurrency: 1,
        discard: true,
      }),
    ),
  ).pipe(Layer.provideMerge(appLayerOn(0)))

const openTracer = (setup: TestRendererSetup) => press(setup, "]")

const showEffectTracer = async (setup: TestRendererSetup) => {
  await pressLeader(setup)
  await press(setup, "p")
  await press(setup, "e")
}

const openEffectTracer = showEffectTracer

const checkoutStart = 1_790_000_000_000_000_000n

const afterCheckoutStart = (micros: number) => `${checkoutStart + BigInt(micros) * 1000n}`

const checkoutJson = TracerFixtures.spanJson({
  spanId: "checkout",
  name: "checkout",
  status: TracerFixtures.startedAt(afterCheckoutStart(0)),
})

const checkoutIn = (traceId: string) => [
  TracerFixtures.span({
    spanId: "poll",
    traceId,
    name: "poll",
    status: TracerFixtures.succeededBetween(afterCheckoutStart(1000), afterCheckoutStart(1500)),
  }),
  TracerFixtures.span({
    spanId: "auth",
    traceId,
    name: "auth",
    status: TracerFixtures.succeededBetween(afterCheckoutStart(200), afterCheckoutStart(1000)),
    parent: TracerFixtures.someParent(checkoutJson),
  }),
  TracerFixtures.span({
    spanId: "charge",
    traceId,
    name: "charge",
    status: TracerFixtures.failedBetween(afterCheckoutStart(1000), afterCheckoutStart(2500), "card declined"),
    parent: TracerFixtures.someParent(checkoutJson),
    attributes: `[["payment.provider","stripe"]]`,
  }),
  TracerFixtures.span({
    spanId: "render",
    traceId,
    name: "render",
    status: TracerFixtures.startedAt(afterCheckoutStart(2600)),
    parent: TracerFixtures.someParent(checkoutJson),
  }),
]

const checkout = checkoutIn("trace-1")

const wallClockAt = (nanos: bigint) =>
  Layer.effect(
    Clock.Clock,
    Clock.clockWith((clock) =>
      Effect.succeed({
        sleep: (duration: Duration.Duration) => clock.sleep(duration),
        monotonicTimeNanos: clock.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
        currentTimeNanos: Effect.succeed(nanos),
        currentTimeNanosUnsafe: () => nanos,
        currentTimeMillis: Effect.succeed(Number(nanos / 1_000_000n)),
        currentTimeMillisUnsafe: () => Number(nanos / 1_000_000n),
      }),
    ),
  )

const checkoutAtFourMillis: AppLayer = withSpans(checkout).pipe(
  Layer.provideMerge(wallClockAt(checkoutStart + 4_000_000n)),
)

const longTraceId = "4bf92f3577b34da6a3ce929d0e0e4736"

const withLongTraceId: AppLayer = withSpans(checkoutIn(longTraceId)).pipe(
  Layer.provideMerge(wallClockAt(checkoutStart + 4_000_000n)),
)

const paneRows = async (setup: TestRendererSetup) =>
  Function.pipe(await frameRows(setup), Array.map(paneContent), Array.getSomes)

const detailsRows = async (setup: TestRendererSetup) =>
  Function.pipe(
    await frameRows(setup),
    Array.map((row) =>
      Option.fromNullishOr(/││ (.*?) *│$/.exec(row)?.[1]).pipe(Option.map((inside) => inside.trimEnd())),
    ),
    Array.getSomes,
  )

const colorsOfBackground = async (setup: TestRendererSetup) =>
  (await AppSession.settledSpans(setup)).lines[3]?.spans[0]?.bg.toInts()

const treeRows = paneRows

const paneTitleOf = (view: string) =>
  Match.value(view).pipe(
    Match.when("Tracer · Tree", () => "Tree · newest first"),
    Match.when("Tracer · Operations", () => "Operations · by span name"),
    Match.when("Tracer · Heatmap", () => "Heatmap · duration over time"),
    Match.when("Tracer · Waterfall", () => "Waterfall · all traces"),
    Match.when("Tracer · Flame", () => "Flame · all traces"),
    Match.when("Metrics · Charts", () => "Metrics"),
    Match.orElse(() => view),
  )

const spanRows = async (setup: TestRendererSetup) =>
  Function.pipe(
    await treeRows(setup),
    Array.filter((row) => /^ *[▸▾·] /.test(row)),
    Array.map((row) => row.replaceAll(/(\S) {2,}/g, "$1  ").trimEnd()),
  )

const overflowRow = async (setup: TestRendererSetup) =>
  Option.getOrElse(
    Array.findFirst(await treeRows(setup), (row) => row.startsWith("rows ")),
    () => "",
  )

const requestJson = TracerFixtures.spanJson({ spanId: "request", name: "request" })

const traces = [
  TracerFixtures.span({
    spanId: "external-child",
    name: "from another app",
    parent: TracerFixtures.someParent(TracerFixtures.externalSpanJson("remote")),
  }),
  TracerFixtures.span({ spanId: "busy", name: "busy", status: TracerFixtures.startedAt("1000") }),
  TracerFixtures.span({
    spanId: "broken",
    name: "broken",
    status: TracerFixtures.failedBetween("1000", "2000001000", "boom"),
  }),
  TracerFixtures.span({
    spanId: "query",
    name: "db.query",
    status: TracerFixtures.failedBetween("2000", "12000", "boom"),
    parent: TracerFixtures.someParent(requestJson),
  }),
  TracerFixtures.span({
    spanId: "render",
    name: "render",
    status: TracerFixtures.startedAt("3000"),
    parent: TracerFixtures.someParent(requestJson),
  }),
  TracerFixtures.span({
    spanId: "request",
    name: "request",
    status: TracerFixtures.succeededBetween("1000", "3501000"),
    attributes: `[["http.route","/orders"]]`,
  }),
  TracerFixtures.spanEvent("request", "request received", "1500"),
]

const numberedRoots = (count: number) =>
  Array.makeBy(count, (index) => TracerFixtures.span({ spanId: `root-${index + 1}`, name: `root-${index + 1}` }))

const selectedBackground: Rgba = [40, 52, 87, 255]

const isHighlighted = async (setup: TestRendererSetup, text: string) =>
  Function.pipe(
    (await AppSession.settledSpans(setup)).lines,
    Array.flatMap((line) => line.spans),
    Array.some((textSpan) => textSpan.text.includes(text) && Equal.equals(textSpan.bg.toInts(), selectedBackground)),
  )

const paneBorderColors = async (setup: TestRendererSetup) =>
  Function.pipe(
    (await AppSession.settledSpans(setup)).lines[headerRows]?.spans ?? [],
    Array.filter((textSpan) => textSpan.text.startsWith("┌")),
    Array.map((textSpan) => textSpan.fg.toInts()),
  )

const highlightedOn = async (setup: TestRendererSetup, row: number) =>
  Function.pipe(
    (await AppSession.settledSpans(setup)).lines[row]?.spans ?? [],
    Array.filter((textSpan) => Equal.equals(textSpan.bg.toInts(), selectedBackground) && textSpan.text.trim() !== ""),
    Array.map((textSpan) => textSpan.text.trim()),
  )

const sectionShown = async (setup: TestRendererSetup) => Array.join(await highlightedOn(setup, 1), " ")

const viewShown = async (setup: TestRendererSetup) =>
  Function.pipe(
    (await AppSession.settledSpans(setup)).lines[2]?.spans ?? [],
    Array.filter((textSpan) => (textSpan.attributes & TextAttributes.UNDERLINE) !== 0),
    Array.map((textSpan) => textSpan.text.trim()),
    Array.join(" "),
  )

describe("app shell", () => {
  test("first frame shows the seven sections with Clients highlighted, no sidebar, the stopped server, and key hints", async () => {
    const { setup } = await startApp()
    const frame = await AppSession.settledFrame(setup)
    const rows = await frameRows(setup)

    expect(
      Function.pipe(
        rows,
        Array.take(4),
        Array.map((row) => row.trimEnd()),
      ),
    ).toEqual([
      " efftui  server stopped",
      expect.stringMatching(
        /^ {2}Clients {2}Tracer {2}Metrics {2}Context {2}Stack {2}Fibers {2}Breakpoints +\[ \] section$/,
      ),
      expect.stringMatching(/^ {3}List +only view$/),
      "",
    ])
    expect(await sectionShown(setup)).toBe("Clients")
    expect(frame).not.toContain("Surfaces")
    expect(frame).not.toContain("Effect Tracer")
    expect(await titleRow(setup)).toMatch(/^┌─ Clients ─+┐┌─ Selected client ─+┐$/)
    expect(frame).toContain("│ Server stopped ")
    expect(frame).toContain("│ Start it with ctrl+x s s ")
    expect(await statusRow(setup)).toBe(
      " q quit  ? help  ctrl+x menu  j/k select  s start/stop  enter activate  y copy  o location  tab/shift+tab pane  [/] section",
    )
  })

  test("an 80 column status line keeps quit, help and the leader and drops whole hints that do not fit", async () => {
    const { setup } = await startApp({ width: 80 })

    expect(await statusRow(setup)).toBe(
      " q quit  ? help  ctrl+x menu  j/k select  s start/stop  enter activate  y copy",
    )
  })

  test("[ from Clients wraps to Breakpoints, and ] walks all seven sections back to Clients", async () => {
    const { setup } = await startApp()

    await press(setup, "[")

    const trail = [
      await sectionShown(setup),
      ...(await AppSession.inOrder(Array.range(1, 7), async () => {
        await press(setup, "]")

        return `${await sectionShown(setup)}: ${(await titleRow(setup))?.split("─")[1]?.trim() ?? "no title"}`
      })),
    ]

    expect(trail).toEqual([
      "Breakpoints",
      "Clients: Clients",
      "Tracer: Tree · newest first",
      "Metrics: Metrics · Tree",
      "Context: Effect Context",
      "Stack: Span Stack",
      "Fibers: Fibers",
      "Breakpoints: Breakpoints",
    ])
  })

  test("v on the Tracer walks Tree, Operations, Heatmap, Waterfall and Flame back to Tree, and shift+v from Tree shows Flame", async () => {
    const { setup } = await startApp()

    await press(setup, "]")

    const trail = [
      await viewShown(setup),
      ...(await AppSession.inOrder(Array.range(1, 5), async () => {
        await press(setup, "v")

        return await viewShown(setup)
      })),
    ]

    await press(setup, "v", { shift: true })

    expect([...trail, await viewShown(setup), (await frameRows(setup))[2]?.trimEnd().split(" ").at(-1)]).toEqual([
      "Tree",
      "Operations",
      "Heatmap",
      "Waterfall",
      "Flame",
      "Tree",
      "Flame",
      "5/5",
    ])
  })

  test("each section keeps its view while another section shows", async () => {
    const { setup } = await startApp()

    await press(setup, "]")
    await press(setup, "v", { shift: true })
    await press(setup, "]")
    await press(setup, "v")
    await press(setup, "[")

    const tracer = await titleRow(setup)

    await press(setup, "]")

    expect([tracer, await titleRow(setup)]).toEqual([
      expect.stringMatching(/^┌─ Flame · all traces ─/),
      expect.stringMatching(/^┌─ Metrics · sparkline per series ─/),
    ])
  })

  test("ctrl+x p e shows Tracer · Waterfall, with Tracer highlighted in the section row and Waterfall in the view row", async () => {
    const { setup } = await startApp()

    await pressLeader(setup)
    await press(setup, "p")
    await press(setup, "e")

    expect([await titleRow(setup), await sectionShown(setup), await viewShown(setup)]).toEqual([
      expect.stringMatching(/^┌─ Waterfall · all traces ─/),
      "Tracer",
      "Waterfall",
    ])
  })

  test("tab moves the accent border from the client list to the selected client's details, and shift+tab moves it back", async () => {
    const { setup } = await startApp()

    const borders = [await paneBorderColors(setup)]

    await press(setup, "TAB")
    borders.push(await paneBorderColors(setup))
    await press(setup, "TAB", { shift: true })
    borders.push(await paneBorderColors(setup))

    expect(borders).toEqual([
      [activeBorder, idleBorder],
      [idleBorder, activeBorder],
      [activeBorder, idleBorder],
    ])
  })

  test("on Effect Context, tab hands the accent to the Selected service details and shift+tab hands it back", async () => {
    const { setup } = await startApp()

    await press(setup, "]")
    await press(setup, "]")
    await press(setup, "]")

    const onMain = await paneBorderColors(setup)

    await press(setup, "TAB")

    const onDetails = await paneBorderColors(setup)

    await press(setup, "TAB", { shift: true })

    expect([onMain, onDetails, await paneBorderColors(setup)]).toEqual([
      [activeBorder, idleBorder],
      [idleBorder, activeBorder],
      [activeBorder, idleBorder],
    ])
    expect(await titleRow(setup)).toContain("┌─ Selected service ─")
  })

  test("q quits", async () => {
    const { setup, app } = await startApp()

    await press(setup, "q")

    expect(AppSession.hasQuit(app)).toBe(true)
  })

  test("ctrl+c quits", async () => {
    const { setup, app } = await startApp()

    await press(setup, "c", { ctrl: true })

    expect(AppSession.hasQuit(app)).toBe(true)
  })
})

describe("leader menu", () => {
  test("ctrl+x opens the which-key menu with the Sections and Server sub-menus and shows the pending key", async () => {
    const { setup } = await startApp()

    await pressLeader(setup)

    const frame = await AppSession.settledFrame(setup)

    expect(frame).toContain("╭─ ctrl+x ─")
    expect(frame).toContain("│ p  +Sections ")
    expect(frame).toContain("│ s  +Server ")
    expect(await statusRow(setup)).toBe(" ctrl+x …")
  })

  test("ctrl+x p lists every section under its key, and e for the Tracer's Waterfall", async () => {
    const { setup } = await startApp()

    await pressLeader(setup)
    await press(setup, "p")

    const frame = await AppSession.settledFrame(setup)

    expect(frame).toContain("╭─ ctrl+x p ─")
    expect(frame).toContain("│ c  Clients ")
    expect(frame).toContain("│ t  Tracer ")
    expect(frame).toContain("│ m  Metrics ")
    expect(frame).toContain("│ x  Effect Context ")
    expect(frame).toContain("│ s  Span Stack ")
    expect(frame).toContain("│ f  Fibers ")
    expect(frame).toContain("│ b  Breakpoints ")
    expect(frame).toContain("│ e  Tracer: Waterfall ")
  })

  test("ctrl+x s lists the commands that start and stop the DevTools server", async () => {
    const { setup } = await startApp()

    await pressLeader(setup)
    await press(setup, "s")

    const frame = await AppSession.settledFrame(setup)

    expect(frame).toContain("│ s  Start the DevTools server ")
    expect(frame).toContain("│ x  Stop the DevTools server ")
  })

  test("ctrl+x p m shows Metrics in the main pane and closes the menu", async () => {
    const { setup } = await startApp()

    await pressLeader(setup)
    await press(setup, "p")
    await press(setup, "m")

    const frame = await AppSession.settledFrame(setup)

    expect(await titleRow(setup)).toContain("┌─ Metrics · Tree ─")
    expect(await sectionShown(setup)).toBe("Metrics")
    expect(frame).not.toContain("╭─ ctrl+x")
    expect(await statusRow(setup)).toBe(
      " q quit  ? help  ctrl+x menu  v view  j/k select  l expand  h collapse  r clear and pause  p resume  +/- interval  y copy  o location",
    )
  })

  test("esc after ctrl+x closes the menu and leaves the screen as it was", async () => {
    const { setup } = await startApp()
    const before = await AppSession.settledFrame(setup)

    await pressLeader(setup)
    await pressEscape(setup)

    expect(await AppSession.settledFrame(setup)).toBe(before)
    expect(await AppSession.settledFrame(setup)).not.toContain("+Sections")
  })

  test("ctrl+c quits while the leader menu is open", async () => {
    const { setup, app } = await startApp()

    await pressLeader(setup)
    await press(setup, "c", { ctrl: true })

    expect(AppSession.hasQuit(app)).toBe(true)
  })

  test("backspace steps back from the Sections sub-menu to the leader menu", async () => {
    const { setup } = await startApp()

    await pressLeader(setup)
    await press(setup, "p")
    await press(setup, "BACKSPACE")

    expect(await AppSession.settledFrame(setup)).toContain("│ p  +Sections ")
    expect(await statusRow(setup)).toBe(" ctrl+x …")
  })
})

const pageDown = "\u001b[6~"

const pageUp = "\u001b[5~"

describe("help panel", () => {
  test("? opens help listing each command with its keys, grouped by category, and the scroll and close keys", async () => {
    const { setup } = await startApp()

    await press(setup, "?")

    const frame = await AppSession.settledFrame(setup)

    expect(frame).toContain("╭─ Help ─")
    expect(frame).toContain("│ General ")
    expect(frame).toContain("│ q             Quit ")
    expect(frame).toContain("│ ctrl+c        Quit from any mode ")
    expect(frame).toContain("│ ?             Show or hide this help ")
    expect(frame).toContain("│ ctrl+x e      Export the spans and metrics to a JSON file ")
    expect(frame).toContain("│ ctrl+x        Open the leader menu ")
    expect(frame).toContain("│ Navigation ")
    expect(frame).toContain("│ tab           Next pane ")
    expect(frame).toContain("│ j, down       Scroll the details down ")
    expect(await statusRow(setup)).toBe(" esc close  ? help  j/k scroll")
  })

  test("j scrolls the help panel down instead of moving the client cursor", async () => {
    const { setup } = await startApp()

    await press(setup, "?")

    expect(await AppSession.settledFrame(setup)).not.toContain("│ ctrl+x p f    Fibers ")

    await press(setup, "j")

    const frame = await AppSession.settledFrame(setup)

    expect(frame).toContain("╭─ Help ─")
    expect(frame).not.toContain("│ General ")
    expect(frame).toContain("│ ctrl+x p f    Fibers ")

    await pressEscape(setup)

    expect(await sectionShown(setup)).toBe("Clients")
    expect(await titleRow(setup)).toContain("┌─ Clients ─")
  })

  test("end scrolls help to its last row and home back to its first", async () => {
    const { setup } = await startApp()

    await press(setup, "?")
    await press(setup, "END")

    const frame = await AppSession.settledFrame(setup)

    expect(frame).toContain("│ Themes ")
    expect(frame).toContain("│ ctrl+x t      Choose a theme ")
    expect(frame).toContain("│ down, ctrl+n  Highlight the next theme ")
    expect(frame).toContain("│ up, ctrl+p    Highlight the previous theme ")
    expect(frame).toContain("│ enter         Keep the highlighted theme ")
    expect(frame).toContain("│ esc           Restore the theme and close ")
    expect(frame).toContain("│ esc           Close help ")
    expect(frame).not.toContain("│ General ")

    await press(setup, "HOME")

    expect(await AppSession.settledFrame(setup)).toContain("│ General ")
  })

  test("page down scrolls the help down and page up scrolls it back up", async () => {
    const { setup } = await startApp()

    await press(setup, "?")
    await press(setup, pageDown)

    const below = await AppSession.settledFrame(setup)

    await press(setup, pageUp)

    const above = await AppSession.settledFrame(setup)

    expect([below.includes("│ q             Quit "), below.includes("│ ctrl+x p f    Fibers ")]).toEqual([false, true])
    expect([above.includes("│ q             Quit "), above.includes("│ ctrl+x p f    Fibers ")]).toEqual([true, false])
  })

  test("help scrolled to its end and closed opens on its first row again", async () => {
    const { setup } = await startApp()

    await press(setup, "?")
    await press(setup, "END")

    const atTheEnd = (await AppSession.settledFrame(setup)).includes("│ General")

    await pressEscape(setup)
    await press(setup, "?")

    expect([atTheEnd, (await AppSession.settledFrame(setup)).includes("│ General")]).toEqual([false, true])
  })

  test("on a tall terminal the help panel is as tall as its rows and centred", async () => {
    const { setup } = await startApp({ width: 140, height: 135 })

    await press(setup, "?")
    // The scrollbox measures its content one frame after it mounts.
    await setup.renderOnce()

    const rows = await frameRows(setup)
    const top = rows.findIndex((row) => row.includes("╭─ Help ─"))
    const lastRow = rows.findIndex((row) => row.includes("│ esc           Close help "))

    expect(top).toBe(5)
    expect(rows[lastRow + 1]).toContain("╰──")
    expect(
      Array.filter(rows, (row) => row.includes("│ Selection ") || row.includes("│ y ") || row.includes("│ o ")),
    ).toEqual([
      expect.stringContaining("│ Selection "),
      expect.stringContaining("│ y             Copy the selected row's value "),
      expect.stringContaining("│ o             Open the selected row's location in an editor "),
    ])
  })

  test("help names the view of each Waterfall and Flame key, so their keys read apart under Tracer", async () => {
    const { setup } = await startApp({ width: 140, height: 127 })

    await press(setup, "?")
    await setup.renderOnce()

    const rows = Array.filter(await frameRows(setup), (row) => /│ (0|t|enter) +(Waterfall|Flame):/.test(row))

    expect(rows).toEqual([
      expect.stringContaining("│ 0             Waterfall: fit the whole trace "),
      expect.stringContaining("│ t             Waterfall: all traces or the selected trace "),
      expect.stringContaining("│ enter         Waterfall: open the selected span in an editor "),
      expect.stringContaining("│ enter         Flame: zoom so the selected box fills the width "),
      expect.stringContaining("│ 0             Flame: reset the zoom "),
      expect.stringContaining("│ t             Flame: all traces or the waterfall's trace "),
    ])
  })

  test("q does not quit while help is open", async () => {
    const { setup, app } = await startApp()

    await press(setup, "?")
    await press(setup, "q")

    expect(AppSession.hasQuit(app)).toBe(false)
    expect(await AppSession.settledFrame(setup)).toContain("╭─ Help ─")
  })

  test("esc closes help and base keys work again", async () => {
    const { setup } = await startApp()

    await press(setup, "?")
    await pressEscape(setup)

    expect(await AppSession.settledFrame(setup)).not.toContain("╭─ Help ─")

    await press(setup, "]")

    expect(await titleRow(setup)).toContain("┌─ Tree · newest first ─")
  })

  test("? closes help again", async () => {
    const { setup } = await startApp()

    await press(setup, "?")
    await press(setup, "?")

    expect(await AppSession.settledFrame(setup)).not.toContain("╭─ Help ─")
  })

  test("ctrl+c quits from help", async () => {
    const { setup, app } = await startApp()

    await press(setup, "?")
    await press(setup, "c", { ctrl: true })

    expect(AppSession.hasQuit(app)).toBe(true)
  })
})

describe("clients pane", () => {
  test("s with the Clients pane focused starts the server, and the pane explains how to connect an app", async () => {
    const { setup } = await startApp()
    const port = await startServerFromPane(setup)
    const frame = await AppSession.settledFrame(setup)

    expect(port).toBeGreaterThan(0)
    expect(await appStatusRow(setup)).toBe(` efftui  server listening on :${port} · 0 clients`)
    expect(frame).toContain(`│ Server listening on port ${port} `)
    expect(frame).toContain("│ No clients connected. ")
    expect(frame).toContain("│ Start this TUI before your app: the DevTools client connects once, when its layer ")
    expect(frame).toContain("│   DevTools.layer( ")
    expect(frame).toContain(`│     "ws://localhost:${port}/?name=my-app" `)
  })

  test("an app started after the TUI is listed under its URL name, marked active, and counted in the header; the cursor stays while the details have focus", async () => {
    const { setup, scope } = await startApp()
    const port = await startServerFromPane(setup)

    await connectApp(scope, { port, name: "demo-app" })
    await frameWhere(setup, showing("demo-app"))

    expect(Option.getOrThrow(await paneRow(setup, "demo-app"))).toMatch(/^▸ ● demo-app {2}#1 {2}connected \d+s ago$/)
    expect(await appStatusRow(setup)).toMatch(
      new RegExp(`^ efftui  demo-app · server listening on :${port} · 1 client( · \\d+ traces? · \\d+ spans?)?$`),
    )
    expect(await AppSession.settledFrame(setup)).not.toContain("No clients connected.")

    await press(setup, "TAB")

    expect(Option.getOrThrow(await paneRow(setup, "demo-app"))).toMatch(/^▸ ● demo-app {2}#1 {2}connected \d+s ago$/)
    expect(await isHighlighted(setup, "#1  connected")).toBe(true)
  })

  test("the selected client's details show its identity, connection time and URL, and the log records the connection", async () => {
    const { setup, scope } = await startApp()
    const port = await startServerFromPane(setup)

    await connectApp(scope, { port, name: "demo-app" })
    await frameWhere(setup, showing("demo-app · #1 · active"))

    expect([
      Array.take(await detailsRows(setup), 6),
      Function.pipe(
        await paneRows(setup),
        Array.filter((row) => / {2}\d\d:\d\d:\d\d /.test(row)),
        Array.map((row) => row.slice(11).trimEnd()),
      ),
    ]).toEqual([
      [
        "demo-app · #1 · active",
        expect.stringMatching(/^Connected \d\d:\d\d:\d\d · \d+s ago$/),
        `URL       ws://localhost:${port}/?name=demo-app`,
        "",
        "Metrics poll the active client.",
        "The Tracer shows spans from every client.",
      ],
      [
        "demo-app #1                made active",
        "demo-app #1                connected",
        `server                     listening on port ${port}`,
      ],
    ])
  })

  test("j with the details focused scrolls them and leaves the client cursor, so enter after shift+tab activates the client it was on", async () => {
    const { setup, scope } = await startApp()
    const port = await startServerFromPane(setup)

    await connectApp(scope, { port, name: "first" })
    await frameWhere(setup, showing("first · #1 · active"))
    await connectApp(scope, { port, name: "second" })
    await frameWhere(setup, showing("○ second"))
    await press(setup, "j")
    await press(setup, "TAB")

    const beforeScroll = (await detailsRows(setup))[0]

    await press(setup, "j")
    await press(setup, "j")

    const scrolled = (await detailsRows(setup))[0]
    const maybeCursorWhileDetails = await paneRow(setup, "second")

    await press(setup, "TAB", { shift: true })
    await press(setup, "RETURN")
    await frameWhere(setup, showing("▸ ● second "))

    expect([beforeScroll, scrolled, maybeCursorWhileDetails, await isHighlighted(setup, "#2  connected")]).toEqual([
      "second · #2",
      `URL       ws://localhost:${port}/?name=second`,
      Option.some(expect.stringMatching(/^▸ ○ second /)),
      true,
    ])
  })

  test("at 80 x 24 with no client selected, tab and j scroll the details to the server's status and client count, also after a disconnect", async () => {
    const { setup, scope } = await startApp({ width: 80, height: 24 })

    await press(setup, "TAB")
    await press(setup, "j")
    await press(setup, "j")

    const beforeAnyClient = await stackedDetailsRows(setup)

    await press(setup, "TAB", { shift: true })

    const port = await startServerFromPane(setup)

    await connectApp(scope, { port, name: "demo-app" })
    await frameWhere(setup, showing("demo-app · #1 · active"))
    await press(setup, "s")
    await frameWhere(setup, showing("server stopped"))
    await press(setup, "TAB")
    await press(setup, "j")
    await press(setup, "j")

    expect([beforeAnyClient, await stackedDetailsRows(setup)]).toEqual([
      ["Server", "Status    stopped", "Clients   0 connected"],
      ["Server", "Status    stopped", "Clients   0 connected"],
    ])
  })

  test("at 80 x 24 after a failed start, tab and j scroll the details to the failure's reason", async () => {
    const { setup, port } = await failToStartOnHeldPort(80)

    expect(await AppSession.settledFrame(setup)).toContain(
      "The port is already in use. Free it before starting the listener again.",
    )

    await press(setup, "TAB")

    await pressEach(setup, Array.replicate("j", 3))

    expect(await stackedDetailsRows(setup)).toEqual([
      `Status    failed to start on port ${port}`,
      "Reason    The port is already in use...t before starting the listener again.",
      "Clients   0 connected",
    ])
  })

  test("at 80 x 24 the selected client's details open on its identity, connection time and URL", async () => {
    const { setup, scope } = await startApp({ width: 80, height: 24 })
    const port = await startServerFromPane(setup)

    await connectApp(scope, { port, name: "demo-app" })
    await frameWhere(setup, showing("demo-app · #1 · active"))

    expect(await stackedDetailsRows(setup)).toEqual([
      "demo-app · #1 · active",
      expect.stringMatching(/^Connected \d\d:\d\d:\d\d · \d+s ago$/),
      `URL       ws://localhost:${port}/?name=demo-app`,
    ])
  })

  test("at 80 x 24 a client scrolled, left and returned to, or clamped back to after a disconnect, shows its details from the top", async () => {
    const { setup, scope } = await startApp({ width: 80, height: 24 })
    const port = await startServerFromPane(setup)
    const secondScope = Scope.forkUnsafe(scope)

    await connectAppsInTurn(setup, { scope, port, names: ["first"] })
    await connectAppsInTurn(setup, { scope: secondScope, port, names: Array.drop(["first", "second"], 1) })
    await press(setup, "TAB")
    await press(setup, "j")
    await press(setup, "j")

    const scrolled = (await stackedDetailsRows(setup))[0]

    await press(setup, "TAB", { shift: true })
    await press(setup, "j")
    await press(setup, "k")
    await press(setup, "TAB")

    const returned = (await stackedDetailsRows(setup))[0]

    await press(setup, "j")
    await press(setup, "j")
    await press(setup, "TAB", { shift: true })
    await press(setup, "j")
    await AppSession.closeScope(secondScope)
    await frameWhere(setup, (frame) => / · 1 client( ·|$)/.test(appStatusRowIn(frame) ?? ""))

    expect([scrolled, returned, (await stackedDetailsRows(setup))[0]]).toEqual([
      `URL       ws://localhost:${port}/?name=first`,
      "first · #1 · active",
      "first · #1 · active",
    ])
  })

  test("at 80 x 24 with twelve apps the last one selected stays drawn, the newest connection events show, and the log stays bounded through churn", async () => {
    const { setup, scope } = await startApp({ width: 80, height: 24 })
    const port = await startServerFromPane(setup)

    await connectAppsInTurn(setup, { scope, port, names: twelveApps })

    await pressEach(setup, Array.replicate("j", 11))

    const twelve = [
      await appStatusRow(setup),
      await statusRow(setup),
      await stackedClientsRows(setup),
      (await stackedDetailsRows(setup))[0],
    ]

    await press(setup, "s")
    await frameWhere(setup, showing("server stopped"))

    const restartedOn = await startServerFromPane(setup)

    await connectAppsInTurn(setup, { scope, port: restartedOn, names: twelveApps })
    await press(setup, "s")
    await frameWhere(setup, showing("server stopped"))

    expect([...twelve, (await stackedClientsRows(setup)).slice(2, 7)]).toEqual([
      expect.stringMatching(
        new RegExp(`^ efftui  (app-1 · )?server listening on :${port} · 12 clients( · \\d+ traces? · \\d+ spans?)?$`),
      ),
      " q quit  ? help  ctrl+x menu  j/k select  s start/stop  enter activate  y copy",
      [
        `Server listening on port ${port}`,
        "",
        expect.stringMatching(/^ {2}○ app-8 {2}#8 {2}connected \d+s ago$/),
        expect.stringMatching(/^ {2}○ app-9 {2}#9 {2}connected \d+s ago$/),
        expect.stringMatching(/^ {2}○ app-10 {2}#10 {2}connected \d+s ago$/),
        expect.stringMatching(/^ {2}○ app-11 {2}#11 {2}connected \d+s ago$/),
        expect.stringMatching(/^▸ ○ app-12 {2}#12 {2}connected \d+s ago$/),
        "",
        "Connection log · newest 3 of 14",
        expect.stringMatching(/^ {2}\d\d:\d\d:\d\d app-12 #12 +connected$/),
        expect.stringMatching(/^ {2}\d\d:\d\d:\d\d app-11 #11 +connected$/),
        expect.stringMatching(/^ {2}\d\d:\d\d:\d\d app-10 #10 +connected$/),
      ],
      "app-12 · #12",
      [
        "Start it with ctrl+x s s",
        "",
        "Connection log · newest 7 of 50",
        expect.stringMatching(/^ {2}\d\d:\d\d:\d\d server +stopped$/),
        expect.stringMatching(/^ {2}\d\d:\d\d:\d\d app-1 #13 +disconnected$/),
      ],
    ])
  })

  test.each([
    { overlay: "help", open: ["?"], close: "ESCAPE" },
    { overlay: "theme picker", open: ["x", "t"], close: "ESCAPE" },
    { overlay: "leader menu", open: ["x"], close: "ESCAPE" },
  ] as const)(
    "closing the $overlay over the focused details leaves them focused, so j still scrolls them",
    async (dialog) => {
      const { setup } = await startApp({
        layer: serving(DevToolsDomain.ServerStatus.Listening({ port: 34_437 }), ["checkout"]),
      })

      await frameWhere(setup, showing("checkout · #1 · active"))
      await press(setup, "TAB")

      const background = await colorsOfBackground(setup)

      await AppSession.inOrder(dialog.open, (key, index) =>
        press(setup, key, { ctrl: index === 0 && dialog.overlay !== "help" }),
      )

      await press(setup, dialog.close)
      await press(setup, "j")

      expect([await paneBorderColors(setup), (await detailsRows(setup))[0], await colorsOfBackground(setup)]).toEqual([
        [idleBorder, activeBorder],
        expect.stringMatching(/^Connected \d\d:\d\d:\d\d · \d+s ago$/),
        background,
      ])
    },
  )

  test("a theme previewed and cancelled over the focused details restores the theme and leaves the details focused", async () => {
    const { setup } = await startApp({
      layer: serving(DevToolsDomain.ServerStatus.Listening({ port: 34_437 }), ["checkout"]),
    })

    await frameWhere(setup, showing("checkout · #1 · active"))
    await press(setup, "TAB")

    const configured = await colorsOfBackground(setup)

    await pressLeader(setup)
    await press(setup, "t")
    await press(setup, "ARROW_DOWN")

    const previewed = await colorsOfBackground(setup)

    await pressEscape(setup)

    expect([
      Equal.equals(previewed, configured),
      await colorsOfBackground(setup),
      await paneBorderColors(setup),
    ]).toEqual([false, configured, [idleBorder, activeBorder]])
  })

  test("j moves the cursor to the next client and enter makes that client the active one", async () => {
    const { setup, scope } = await startApp()
    const port = await startServerFromPane(setup)

    await connectApp(scope, { port, name: "first" })
    await frameWhere(setup, showing("first"))
    await connectApp(scope, { port, name: "second" })
    await frameWhere(setup, showing("second"))

    expect(await paneRow(setup, "first")).toEqual(Option.some(expect.stringMatching(/^▸ ● first /)))
    expect(await paneRow(setup, "second")).toEqual(Option.some(expect.stringMatching(/^ {2}○ second /)))

    await press(setup, "j")

    expect(await paneRow(setup, "first")).toEqual(Option.some(expect.stringMatching(/^ {2}● first /)))
    expect(await paneRow(setup, "second")).toEqual(Option.some(expect.stringMatching(/^▸ ○ second /)))

    await press(setup, "RETURN")
    await frameWhere(setup, showing("▸ ● second "))

    expect(await paneRow(setup, "first")).toEqual(Option.some(expect.stringMatching(/^ {2}○ first /)))
  })

  test("s while listening stops the server, which disconnects the apps", async () => {
    const { setup, scope } = await startApp()
    const port = await startServerFromPane(setup)

    await connectApp(scope, { port, name: "demo-app", program: oneSpanThenIdle })
    await frameWhere(setup, showing("demo-app"))
    await frameWhere(setup, showing(" · 1 trace · 1 span"))
    await press(setup, "s")
    await frameWhere(setup, showing("server stopped"))

    const frame = await AppSession.settledFrame(setup)

    expect(await appStatusRow(setup)).toBe(" efftui  server stopped · 1 trace · 1 span")
    expect(frame).toContain("│ Server stopped ")
    expect(frame).not.toContain("● demo-app")
    expect(
      Function.pipe(
        await paneRows(setup),
        Array.filter((row) => row.includes("demo-app") || row.includes("server ")),
        Array.map((row) => row.slice(11)),
      ),
    ).toEqual([
      "server                     stopped",
      "demo-app #1                disconnected",
      "demo-app #1                made active",
      "demo-app #1                connected",
      `server                     listening on port ${port}`,
    ])
  })

  test("ctrl+x s s starts and ctrl+x s x stops the server from the leader menu", async () => {
    const { setup } = await startApp()

    await pressLeader(setup)
    await press(setup, "s")
    await press(setup, "s")

    const port = await listeningPort(setup)

    expect(await appStatusRow(setup)).toBe(` efftui  server listening on :${port} · 0 clients`)

    await pressLeader(setup)
    await press(setup, "s")
    await press(setup, "x")
    await frameWhere(setup, showing("server stopped"))

    expect(await appStatusRow(setup)).toBe(" efftui  server stopped")
  })

  test("a port already in use shows the failure and recovery in the pane, and the port in the header", async () => {
    const { setup, port } = await failToStartOnHeldPort(140)
    const frame = await AppSession.settledFrame(setup)

    expect(await appStatusRow(setup)).toBe(` efftui  server failed on :${port}`)
    expect(frame).toContain(`│ Error starting server on port ${port} `)
    expect(frame).toContain("│ The port is already in use. Free it before starting the listener again. ")
    expect(frame).toContain("│ Start it with ctrl+x s s ")
  })

  test("at 80 columns after a failed start the header names the port and the status line keeps quit, help and the leader", async () => {
    const { setup, port } = await failToStartOnHeldPort(80)

    expect([await appStatusRow(setup), await statusRow(setup)]).toEqual([
      ` efftui  server failed on :${port}`,
      " q quit  ? help  ctrl+x menu  j/k select  s start/stop  enter activate  y copy",
    ])
  })

  test.each([
    {
      server: "stopped",
      status: DevToolsDomain.ServerStatus.Stopped(),
      apps: [],
      focus: "details",
      row: " q quit  ? help  ctrl+x menu  j/k scroll  y copy  o location  tab/shift+tab pane",
    },
    {
      server: "stopped",
      status: DevToolsDomain.ServerStatus.Stopped(),
      apps: [],
      focus: "main",
      row: " q quit  ? help  ctrl+x menu  j/k select  s start/stop  enter activate  y copy",
    },
    {
      server: "starting",
      status: DevToolsDomain.ServerStatus.Starting({ port: 34_437 }),
      apps: [],
      focus: "details",
      row: " q quit  ? help  ctrl+x menu  j/k scroll  y copy  o location  tab/shift+tab pane",
    },
    {
      server: "starting",
      status: DevToolsDomain.ServerStatus.Starting({ port: 34_437 }),
      apps: [],
      focus: "main",
      row: " q quit  ? help  ctrl+x menu  j/k select  s start/stop  enter activate  y copy",
    },
    {
      server: "listening with no apps",
      status: DevToolsDomain.ServerStatus.Listening({ port: 34_437 }),
      apps: [],
      focus: "details",
      row: " q quit  ? help  ctrl+x menu  j/k scroll  y copy  o location  tab/shift+tab pane",
    },
    {
      server: "listening with no apps",
      status: DevToolsDomain.ServerStatus.Listening({ port: 34_437 }),
      apps: [],
      focus: "main",
      row: " q quit  ? help  ctrl+x menu  j/k select  s start/stop  enter activate  y copy",
    },
    {
      server: "listening with one app",
      status: DevToolsDomain.ServerStatus.Listening({ port: 34_437 }),
      apps: ["app-1"],
      focus: "details",
      row: " q quit  ? help  ctrl+x menu  j/k scroll  y copy  o location  tab/shift+tab pane",
    },
    {
      server: "listening with one app",
      status: DevToolsDomain.ServerStatus.Listening({ port: 34_437 }),
      apps: ["app-1"],
      focus: "main",
      row: " q quit  ? help  ctrl+x menu  j/k select  s start/stop  enter activate  y copy",
    },
    {
      server: "listening with twelve apps",
      status: DevToolsDomain.ServerStatus.Listening({ port: 34_437 }),
      apps: twelveApps,
      focus: "details",
      row: " q quit  ? help  ctrl+x menu  j/k scroll  y copy  o location  tab/shift+tab pane",
    },
    {
      server: "listening with twelve apps",
      status: DevToolsDomain.ServerStatus.Listening({ port: 34_437 }),
      apps: twelveApps,
      focus: "main",
      row: " q quit  ? help  ctrl+x menu  j/k select  s start/stop  enter activate  y copy",
    },
    {
      server: "failed",
      status: DevToolsDomain.ServerStatus.Failed({ port: 34_437, cause: portInUse(34_437) }),
      apps: [],
      focus: "details",
      row: " q quit  ? help  ctrl+x menu  j/k scroll  y copy  o location  tab/shift+tab pane",
    },
    {
      server: "failed",
      status: DevToolsDomain.ServerStatus.Failed({ port: 34_437, cause: portInUse(34_437) }),
      apps: [],
      focus: "main",
      row: " q quit  ? help  ctrl+x menu  j/k select  s start/stop  enter activate  y copy",
    },
    {
      server: "stopped, showing the Tracer,",
      status: DevToolsDomain.ServerStatus.Stopped(),
      apps: [],
      surface: "tracer",
      focus: "main",
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  l expand  h collapse  r reset",
    },
    {
      server: "listening with one app, showing the Tracer,",
      status: DevToolsDomain.ServerStatus.Listening({ port: 34_437 }),
      apps: ["app-1"],
      surface: "tracer",
      focus: "main",
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  l expand  h collapse  r reset",
    },
    {
      server: "stopped, showing the Tracer's Waterfall,",
      status: DevToolsDomain.ServerStatus.Stopped(),
      apps: [],
      surface: "waterfall",
      focus: "main",
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  +/- zoom  </> pan  0 fit",
    },
    {
      server: "listening with twelve apps, showing the Tracer's Waterfall,",
      status: DevToolsDomain.ServerStatus.Listening({ port: 34_437 }),
      apps: twelveApps,
      surface: "waterfall",
      focus: "main",
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  +/- zoom  </> pan  0 fit",
    },
    {
      server: "listening with a hundred apps, showing the Tracer's Waterfall,",
      status: DevToolsDomain.ServerStatus.Listening({ port: 34_437 }),
      apps: hundredApps,
      surface: "waterfall",
      focus: "main",
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  +/- zoom  </> pan  0 fit",
    },
  ])(
    "at 80 columns with the server $server and the $focus focused, the status line keeps quit, help and the leader",
    async (given) => {
      const { setup } = await startApp({ width: 80, height: 24, layer: serving(given.status, given.apps) })

      if (given.surface === "tracer") {
        await press(setup, "]")
      }

      if (given.surface === "waterfall") {
        await showEffectTracer(setup)
      }

      if (given.focus === "details") {
        await press(setup, "TAB")
      }

      expect(await statusRow(setup)).toBe(given.row)
    },
  )

  const openSurface = {
    tracer: openTracer,
    waterfall: openEffectTracer,
    metrics: async (setup: TestRendererSetup) => {
      await pressLeader(setup)
      await press(setup, "p")
      await press(setup, "m")
    },
  }

  test.each([
    {
      view: "Tracer · Tree",
      surface: "tracer",
      keys: [],
      width: 80,
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  l expand  h collapse  r reset",
    },
    {
      view: "Tracer · Tree",
      surface: "tracer",
      keys: [],
      width: 120,
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  l expand  h collapse  r reset  y copy  o location  tab/shift+tab pane",
    },
    {
      view: "Tracer · Operations",
      surface: "tracer",
      keys: ["v"],
      width: 80,
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  s/shift+s sort  r reset",
    },
    {
      view: "Tracer · Operations",
      surface: "tracer",
      keys: ["v"],
      width: 120,
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  s/shift+s sort  r reset  y copy  o location  tab/shift+tab pane",
    },
    {
      view: "Tracer · Heatmap",
      surface: "tracer",
      keys: ["v", "v"],
      width: 80,
      row: " q quit  ? help  ctrl+x menu  v view  h/j/k/l select  n/shift+n name  r reset",
    },
    {
      view: "Tracer · Heatmap",
      surface: "tracer",
      keys: ["v", "v"],
      width: 120,
      row: " q quit  ? help  ctrl+x menu  v view  h/j/k/l select  n/shift+n name  r reset  y copy  o location  tab/shift+tab pane",
    },
    {
      view: "Tracer · Waterfall",
      surface: "waterfall",
      keys: [],
      width: 80,
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  +/- zoom  </> pan  0 fit",
    },
    {
      view: "Tracer · Waterfall",
      surface: "waterfall",
      keys: [],
      width: 120,
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  +/- zoom  </> pan  0 fit  f follow  t trace  y copy  o location",
    },
    {
      view: "Tracer · Flame",
      surface: "waterfall",
      keys: ["v"],
      width: 80,
      row: " q quit  ? help  ctrl+x menu  v view  j/k/h/l select  enter zoom  t trace",
    },
    {
      view: "Tracer · Flame",
      surface: "waterfall",
      keys: ["v"],
      width: 120,
      row: " q quit  ? help  ctrl+x menu  v view  j/k/h/l select  enter zoom  t trace  0 reset zoom  y copy  o location",
    },
    {
      view: "Metrics · Tree",
      surface: "metrics",
      keys: [],
      width: 80,
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  l expand  h collapse",
    },
    {
      view: "Metrics · Tree",
      surface: "metrics",
      keys: [],
      width: 120,
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  l expand  h collapse  r clear and pause  p resume  +/- interval",
    },
    {
      view: "Metrics · Charts",
      surface: "metrics",
      keys: ["v"],
      width: 80,
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  r clear and pause  p resume",
    },
    {
      view: "Metrics · Charts",
      surface: "metrics",
      keys: ["v"],
      width: 120,
      row: " q quit  ? help  ctrl+x menu  v view  j/k select  r clear and pause  p resume  +/- interval  y copy  o location",
    },
  ] as const)("with an app connected, $view at $width columns shows v and then its own keys", async (given) => {
    const { setup } = await startApp({
      width: given.width,
      height: given.width === 80 ? 24 : 35,
      layer: serving(DevToolsDomain.ServerStatus.Listening({ port: 34_437 }), ["app-1"]),
    })

    await openSurface[given.surface](setup)

    await pressEach(setup, given.keys)

    expect([await titleRow(setup), await statusRow(setup)]).toEqual([
      expect.stringContaining(`┌─ ${paneTitleOf(given.view)} `),
      given.row,
    ])
  })

  test("while the server is starting, the header and the pane say so with the port", async () => {
    const { setup } = await startApp({ layer: serving(DevToolsDomain.ServerStatus.Starting({ port: 34_437 })) })

    expect(await appStatusRow(setup)).toBe(" efftui  server starting on :34437")
    expect(await statusRow(setup)).toBe(
      " q quit  ? help  ctrl+x menu  j/k select  s start/stop  enter activate  y copy  o location  tab/shift+tab pane  [/] section",
    )
    expect(await AppSession.settledFrame(setup)).toContain("│ Starting server on port 34437 ")
  })

  test("a connected app's age counts up while it stays connected", async () => {
    const { setup, scope } = await startApp()
    const port = await startServerFromPane(setup)

    await connectApp(scope, { port, name: "demo-app" })
    await frameWhere(setup, showing("demo-app  #1  connected 0s ago"))
    await frameWhere(setup, showing("demo-app  #1  connected 2s ago"))
  })

  test("the Clients pane keys are unbound on other surfaces, so the Tracer offers its own keys and s does not start the server", async () => {
    const { setup } = await startApp()

    await press(setup, "]")
    await press(setup, "s")

    expect(await titleRow(setup)).toContain("┌─ Tree · newest first ─")
    expect(await appStatusRow(setup)).toBe(" efftui  server stopped")
    expect(await statusRow(setup)).toBe(
      " q quit  ? help  ctrl+x menu  v view  j/k select  l expand  h collapse  r reset  y copy  o location  tab/shift+tab pane  [/] section",
    )
  })

  test("quitting closes connected apps with 1001 (going away) and frees the server's port", async () => {
    const appScope = Scope.makeUnsafe()

    try {
      const { setup } = await startApp({ layer: appLayerOn(await pickFreePort()) })
      const port = await startServerFromPane(setup)
      const app = await AppSession.inScope(appScope, connectRawApp(port, "raw-app"))

      await frameWhere(setup, showing("raw-app"))

      const closing = await AppSession.inScope(
        appScope,
        Effect.forever(app.pull).pipe(Effect.flip, Effect.map(closeCodeOf), Effect.forkScoped),
      )

      await press(setup, "q")
      await AppSession.closeSession()

      const rebound = await AppSession.inScope(
        appScope,
        BunWebSocketServer.make(port).pipe(
          Effect.map((server) => server.address.port),
          Effect.scoped,
        ),
      )

      expect(await AppSession.inScope(appScope, Fiber.join(closing))).toEqual(Option.some(1001))
      expect(rebound).toBe(port)
    } finally {
      await AppSession.closeScope(appScope)
    }
  })
})

describe("closing the app", () => {
  test("closing the session waits until the app layer has released every service", async () => {
    const released = Deferred.makeUnsafe<void>()

    const slowRelease = Layer.effectDiscard(
      Effect.addFinalizer(() =>
        Effect.sleep(Duration.seconds(1)).pipe(Effect.andThen(Deferred.succeed(released, undefined))),
      ),
    )

    await AppSession.mountSession(appLayerOn(0).pipe(Layer.provideMerge(slowRelease)))
    await AppSession.closeSession()

    expect(Deferred.isDoneUnsafe(released)).toBe(true)
  })
})

describe("tracer pane", () => {
  test("a dropped app's running span stops at its disconnect as LAST SEEN in every view, while a connected app's span keeps running", async () => {
    const goneScope = Scope.makeUnsafe()
    const { setup, scope } = await startApp({ width: 160, height: 40 })
    const port = await startServerFromPane(setup)
    const startedNanos = `${nanosNow() - 2_000_000_000n}`

    await AppSession.inScope(
      goneScope,
      sendRawSpans(port, "gone-app", [
        TracerFixtures.spanJson({
          spanId: "gone",
          traceId: "trace-gone",
          name: "gone.job",
          status: TracerFixtures.startedAt(startedNanos),
        }),
      ]),
    )
    await AppSession.inScope(
      scope,
      sendRawSpans(port, "live-app", [
        TracerFixtures.spanJson({
          spanId: "live",
          traceId: "trace-live",
          name: "live.job",
          status: TracerFixtures.startedAt(startedNanos),
        }),
      ]),
    )
    await openTracer(setup)
    await frameWhere(setup, (frame) => frame.includes("gone.job") && frame.includes("live.job"))

    const whileConnected = await spanRows(setup)

    await AppSession.closeScope(goneScope)
    await frameWhere(setup, showing("LAST SEEN"))

    const durationOf = async (name: string) =>
      Option.getOrThrow(Array.findFirst(await spanRows(setup), (row) => row.includes(name))).split("  ")[1]

    const frozen = [await durationOf("gone.job"), await durationOf("live.job")]

    await AppSession.letTimePass("300 millis")
    await settle(setup)

    const later = [await durationOf("gone.job"), await durationOf("live.job")]
    const tree = await spanRows(setup)

    await press(setup, "v")

    const operations = Array.filter(await treeRows(setup), (row) => row.includes(".job"))
    const selectedOperation = await detailsRows(setup)

    await press(setup, "v")
    await press(setup, "v")
    await press(setup, "t")
    await frameWhere(setup, showing("Waterfall · all traces"))

    const bars = Array.sort(
      spaced(withoutBars(Array.filter(await waterfall(setup), (row) => row.includes(".job")))),
      String.Order,
    )

    await press(setup, "v")
    await frameWhere(setup, showing("all traces · "))

    expect(whileConnected).toEqual([
      expect.stringMatching(/^· live\.job {2}\S+\+ {2}RUNNING$/),
      expect.stringMatching(/^· gone\.job {2}\S+\+ {2}RUNNING$/),
    ])
    expect(tree).toEqual([
      expect.stringMatching(/^· live\.job {2}\S+\+ {2}RUNNING$/),
      `· gone.job  ${frozen[0] ?? "no duration"}  LAST SEEN`,
    ])
    expect(later[0]).toBe(frozen[0])
    expect(later[1]).not.toBe(frozen[1])
    expect(operations).toEqual([expect.stringMatching(/^gone\.job .* 0$/), expect.stringMatching(/^live\.job .* 1$/)])
    expect(Array.take(selectedOperation, 3)).toEqual([
      "gone.job",
      "0 ended · 0 failed · 0 running",
      "1 last seen running",
    ])
    expect(bars).toEqual([
      `· gone.job  ${frozen[0] ?? "no duration"}  LAST SEEN`,
      expect.stringMatching(/^· live\.job {2}\S+\+ {2}RUNNING$/),
    ])
    expect(Array.join(await framedPaneRows(setup, "Selected path · aggregate"), "\n")).toContain(
      "1 running · 1 last seen running",
    )
  })

  test("an app dropped while another floods the server leaves the client count and its span's LAST SEEN together, frozen at the disconnect", async () => {
    const goneScope = Scope.makeUnsafe()
    const store = Deferred.makeUnsafe<SpanStore["Service"]>()
    const sharingStore = Layer.effectDiscard(SpanStore.use((shared) => Deferred.succeed(store, shared)))

    const { setup, scope } = await startApp({
      width: 160,
      height: 40,
      layer: sharingStore.pipe(Layer.provideMerge(appLayerOn(0))),
    })

    const port = await startServerFromPane(setup)
    const startedNanos = `${nanosNow() - 2_000_000_000n}`

    const busyJson = TracerFixtures.spanJson({
      spanId: "busy",
      traceId: "trace-busy",
      name: "busy.job",
      status: TracerFixtures.startedAt(startedNanos),
    })

    const flood = Array.makeBy(20_000, (index) =>
      TracerFixtures.spanJson({
        spanId: `flood-${index}`,
        traceId: "trace-busy",
        name: "flood",
        status: TracerFixtures.startedAt(startedNanos),
        parent: TracerFixtures.someParent(busyJson),
      }),
    )

    await AppSession.inScope(
      goneScope,
      sendRawSpans(port, "gone-app", [
        TracerFixtures.spanJson({
          spanId: "gone",
          traceId: "trace-gone",
          name: "gone.job",
          status: TracerFixtures.startedAt(startedNanos),
        }),
      ]),
    )
    await AppSession.inScope(scope, sendRawSpans(port, "busy-app", [busyJson]))
    await openTracer(setup)
    await frameWhere(setup, (frame) => frame.includes("gone.job") && frame.includes("busy.job"))

    const beforeDrop = nanosNow()

    await AppSession.inScope(scope, sendRawSpans(port, "flood-app", flood))
    await AppSession.closeScope(goneScope)
    await frameWhere(
      setup,
      (frame) => / · 2 clients · /.test(appStatusRowIn(frame) ?? "") && frame.includes("LAST SEEN"),
    )

    const shown = nanosNow()
    const tree = await AppSession.inScope(scope, Deferred.await(store).pipe(Effect.flatMap((shared) => shared.tree)))

    const maybeLastSeenAt = SpanTree.find(tree, "gone").pipe(
      Option.map(SpanTree.status),
      Option.flatMap(Option.liftPredicate(SpanTree.SpanStatus.$is("LastSeen"))),
      Option.map((status) => status.lastSeenAt),
    )

    expect(await spanRows(setup)).toContainEqual(expect.stringMatching(/^· gone\.job {2}\S+ {2}LAST SEEN$/))
    expect(await spanRows(setup)).toContainEqual(expect.stringMatching(/^▸ busy\.job {2}\S+\+ {2}RUNNING$/))
    expect(Option.map(maybeLastSeenAt, (at) => at >= beforeDrop && at <= shown)).toEqual(Option.some(true))
  })

  test("the Tracer shows every span in the store as a collapsed tree, newest root first, with its duration and outcome", async () => {
    const { setup } = await startApp({ layer: withSpans(traces) })

    await openTracer(setup)
    await frameWhere(setup, showing("3.50ms"))

    expect(await titleRow(setup)).toContain("┌─ Tree · newest first ─")
    expect(Array.take(await spanRows(setup), 4)).toEqual([
      "▸ request  3.50ms  OK",
      "· broken  2.00s  FAILED",
      expect.stringMatching(/^· busy {2}\S+ +RUNNING$/),
      "▸ External Span  EXTERNAL",
    ])
    expect(await statusRow(setup)).toBe(
      " q quit  ? help  ctrl+x menu  v view  j/k select  l expand  h collapse  r reset  y copy  o location  tab/shift+tab pane  [/] section",
    )
  })

  test("l expands the selected span into its child spans while its ids, attributes and events show as Selected span, and h collapses it", async () => {
    const { setup } = await startApp({ layer: withSpans(traces) })

    await openTracer(setup)
    await frameWhere(setup, showing("3.50ms"))
    await press(setup, "l")

    expect(Array.take(await spanRows(setup), 4)).toEqual([
      "▾ request  3.50ms  OK",
      expect.stringMatching(/^ {2}· render {2}\S+ +RUNNING$/),
      "  · db.query  10.00µs  FAILED",
      "· broken  2.00s  FAILED",
    ])
    const facts = Array.take(await detailsRows(setup), 2)

    await press(setup, "TAB")

    await pressEach(setup, Array.replicate("j", 30))

    expect([facts, Array.map(await detailsRows(setup), (row) => row.replaceAll(/(\S) {2,}/g, "$1  "))]).toEqual([
      ["request", "OK · 3.50ms"],
      expect.arrayContaining([
        "span  request",
        "parent  none, a root span",
        "Attributes · 1",
        "http.route  /orders",
        "Events · 1",
        "+500ns  request received",
        "effect.logLe…  INFO",
      ]),
    ])

    await press(setup, "TAB", { shift: true })
    await press(setup, "h")

    expect(Array.take(await spanRows(setup), 2)).toEqual(["▸ request  3.50ms  OK", "· broken  2.00s  FAILED"])
  })

  test("k moves the cursor back up to the previous span", async () => {
    const { setup } = await startApp({ layer: withSpans(traces) })

    await openTracer(setup)
    await frameWhere(setup, showing("3.50ms"))
    await press(setup, "j")
    await press(setup, "j")
    await press(setup, "k")
    await press(setup, "o")

    expect(await noticeRow(setup)).toBe(" broken has no usable source location in its reported attributes")
  })

  test("g from deep in the list goes back to the newest span", async () => {
    const { setup } = await startApp({ layer: withSpans(numberedRoots(40)) })

    await openTracer(setup)
    await frameWhere(setup, showing("root-40"))

    await pressEach(setup, Array.replicate("j", 25))

    await press(setup, "g")
    await press(setup, "o")

    expect(Array.take(await spanRows(setup), 2)).toEqual([
      expect.stringMatching(/^· root-40 /),
      expect.stringMatching(/^· root-39 /),
    ])
    expect(await noticeRow(setup)).toBe(" root-40 has no usable source location in its reported attributes")
  })

  test("the selected span is highlighted as soon as the Tracer shows, and stays highlighted while the details have focus", async () => {
    const { setup } = await startApp({ layer: withSpans(traces) })

    await press(setup, "]")
    await frameWhere(setup, showing("3.50ms"))

    const onMain = await isHighlighted(setup, "request")

    await press(setup, "TAB")

    expect([onMain, await isHighlighted(setup, "request"), await paneBorderColors(setup)]).toEqual([
      true,
      true,
      [idleBorder, activeBorder],
    ])
  })

  test("a span name holding terminal escapes shows them as spaces in its row and in the reveal notice", async () => {
    const { setup } = await startApp({
      layer: withSpans([TracerFixtures.span({ spanId: "bad", name: globalThis.String.raw`app\u001b[31mRED\u0007` })]),
    })

    await openTracer(setup)
    await frameWhere(setup, showing("[31mRED"))
    await press(setup, "o")

    expect(Array.take(await spanRows(setup), 1)).toEqual([expect.stringMatching(/^· app \[31mRED {2}\S+ +RUNNING$/)])
    expect(await noticeRow(setup)).toBe(" app [31mRED  has no usable source location in its reported attributes")
  })

  test("o names the selected span and says its reported attributes have no usable location", async () => {
    const { setup } = await startApp({ layer: withSpans(traces) })

    await openTracer(setup)
    await frameWhere(setup, showing("3.50ms"))
    await press(setup, "j")
    await press(setup, "o")

    expect(await noticeRow(setup)).toBe(" broken has no usable source location in its reported attributes")
  })

  test("r empties the tracer and its details", async () => {
    const { setup } = await startApp({ layer: withSpans(traces) })

    await openTracer(setup)
    await frameWhere(setup, showing("3.50ms"))
    await press(setup, "r")
    await frameWhere(setup, showing("No spans yet."))

    expect([Array.take(await treeRows(setup), 4), (await detailsRows(setup))[0]]).toEqual([
      [
        "all clients · 0 traces · 0 spans · 0 failed · 0 running",
        "",
        "No spans yet.",
        "Spans from every connected app appear here as they start and end.",
      ],
      "No span selected.",
    ])
  })

  test("with more spans than fit, moving the cursor past the bottom row scrolls the rows with it and the overflow line says where it is", async () => {
    const { setup } = await startApp({ layer: withSpans(numberedRoots(40)) })

    await openTracer(setup)
    await frameWhere(setup, showing("root-40"))

    const before = [(await spanRows(setup)).length, await overflowRow(setup)]

    await pressEach(setup, Array.replicate("j", 25))

    expect([
      ...before,
      (await spanRows(setup)).at(0)?.split(" ")[1],
      (await spanRows(setup)).at(-1)?.split(" ")[1],
      await overflowRow(setup),
    ]).toEqual([
      13,
      "rows 1–13 of 40 · ↓ 27 below · selected 1",
      "root-27",
      "root-15",
      "rows 14–26 of 40 · ↑ 13 above · ↓ 14 below · selected 26",
    ])
  })

  test("spans from a connected app show up in the Tracer pane with their attributes in the details", async () => {
    const { setup, scope } = await startApp()
    const port = await startServerFromPane(setup)

    await connectApp(scope, { port, name: "demo-app" })
    await press(setup, "]")
    await frameWhere(setup, (frame) => /· [2-9] traces/.test(frame))
    await press(setup, "j")
    await press(setup, "TAB")

    await AppSession.stepWhile({
      more: async () => !/http\.route +\/orders/.test(await AppSession.settledFrame(setup)),
      step: () => press(setup, "j"),
      maxSteps: 30,
    })

    await frameWhere(setup, (frame) => /http\.route +\/orders/.test(frame))

    expect(await titleRow(setup)).toContain("┌─ Tree · newest first ─")
  })
})

const metricRowBackground = async (setup: TestRendererSetup, metric: { readonly kind: string; readonly id: string }) =>
  Function.pipe(
    (await AppSession.settledSpans(setup)).lines,
    Array.filter((line) =>
      Function.pipe(
        line.spans,
        Array.map((textSpan) => textSpan.text),
        Array.join(""),
      ).includes(`${metric.kind} ${metric.id}`),
    ),
    Array.flatMap((line) => Array.filter(line.spans, (textSpan) => textSpan.text.includes(metric.id))),
    Array.map((textSpan) => textSpan.bg.toInts().join(",")),
  ).at(0)

const openMetricsPane = async (setup: TestRendererSetup) => {
  await press(setup, "]")
  await press(setup, "]")
  await frameWhere(setup, showing("┌─ Metrics · Tree ─"))
}

const startWithDemoMetrics = async (size: Pick<StartOptions, "width" | "height"> = {}) => {
  const { setup, scope } = await startApp(size)
  const port = await startServerFromPane(setup)

  await connectApp(scope, { port, name: "demo-app" })
  await openMetricsPane(setup)
  await frameWhere(setup, showing("demo.requests"))

  return { setup, port }
}

const pressRepeatedly = async (setup: TestRendererSetup, key: Key, count: number): Promise<void> => {
  if (count === 0) {
    return
  }

  await press(setup, key)
  await pressRepeatedly(setup, key, count - 1)
}

const metricRow = async (setup: TestRendererSetup, text: string) =>
  Option.getOrElse(await paneRow(setup, text), () => "")

const paneLines = async (setup: TestRendererSetup) => Array.filter(await paneRows(setup), (line) => line !== "")

describe("metrics pane", () => {
  test("lists the active app's metrics with kind, id and value under the polling state, client, interval and last poll", async () => {
    const { setup } = await startWithDemoMetrics()

    expect(await paneRow(setup, "Polling")).toEqual(
      Option.some(expect.stringMatching(/^Polling · demo-app · 3 series · every 500ms · last poll \d\d:\d\d:\d\d$/)),
    )
    expect(await metricRow(setup, "demo.latency")).toMatch(/^▸ H demo\.latency +[\d.]+ ms \(mean\)$/)
    expect(await metricRow(setup, "demo.queue_depth")).toMatch(/^· G demo\.queue_depth +\d+$/)
    expect(await metricRow(setup, "demo.requests")).toMatch(/^· C demo\.requests +\d+ req$/)
  })

  test("a metric's row shows its other tags beside its id, and its value with its unit at the right", async () => {
    const { setup, scope } = await startApp()
    const port = await startServerFromPane(setup)

    await AppSession.inScope(
      scope,
      MetricsApp.connectMetricsApp(port, [MetricsApp.counter("http.requests", 5, { method: "GET", unit: "req" })]),
    )
    await openMetricsPane(setup)
    await frameWhere(setup, showing("http.requests"))

    expect(await metricRow(setup, "http.requests")).toMatch(/^· C http\.requests {2}method=GET +5 req$/)
  })

  test("enter expands the histogram into its count, sum, min, max and buckets, and h folds it again", async () => {
    const { setup } = await startWithDemoMetrics()

    await press(setup, "RETURN")

    expect(await metricRow(setup, "demo.latency")).toMatch(/^▾ H demo\.latency /)
    expect(await metricRow(setup, "Count")).toMatch(/^ {6}Count +\d+$/)
    expect(await metricRow(setup, "Max")).toMatch(/^ {6}Max +[\d.]+ ms$/)
    expect(await metricRow(setup, "≤ 25 ms")).toMatch(/^ {6}≤ 25 ms +\d+$/)
    expect(await metricRow(setup, "(100, 125] ms")).toMatch(/^ {6}\(100, 125\] ms +\d+$/)
    expect(await metricRow(setup, "> 150 ms")).toMatch(/^ {6}> 150 ms +\d+$/)

    await press(setup, "h")

    expect(await metricRow(setup, "demo.latency")).toMatch(/^▸ H demo\.latency /)
    expect(await AppSession.settledFrame(setup)).not.toContain("Count")
  })

  test("the expanded metrics and the selection are kept while another surface is shown", async () => {
    const { setup } = await startWithDemoMetrics()

    await press(setup, "RETURN")
    await press(setup, "j")
    await press(setup, "]")
    await AppSession.letTimePass(Duration.seconds(1))
    await press(setup, "[")
    await frameWhere(setup, showing("demo.latency"))

    expect([await metricRow(setup, "demo.latency"), await metricRow(setup, "rows 1")]).toEqual([
      expect.stringMatching(/^▾ H demo\.latency /),
      expect.stringMatching(/ · selected 2$/),
    ])
  })

  test("the selected row keeps its highlight when the details take focus, and the details describe it", async () => {
    const { setup } = await startWithDemoMetrics()
    const selected = await metricRowBackground(setup, { kind: "H", id: "demo.latency" })
    const other = await metricRowBackground(setup, { kind: "G", id: "demo.queue_depth" })

    await press(setup, "TAB")

    expect([
      await metricRowBackground(setup, { kind: "H", id: "demo.latency" }),
      selected === other,
      Array.take(await detailsRows(setup), 2),
    ]).toEqual([selected, false, ["demo.latency", expect.stringMatching(/^Histogram · unit ms · [\d.]+ ms \(mean\)$/)]])
  })

  test("r clears the metrics and shows the pause with its resume key, from either focus, and p polls again", async () => {
    const { setup } = await startWithDemoMetrics()

    await press(setup, "TAB")
    await press(setup, "r")
    await frameWhere(setup, showing("│ Paused - press p to resume · demo-app · 0 series · every 500ms "))

    expect(await AppSession.settledFrame(setup)).toContain("│ Metrics cleared. ")
    expect(await AppSession.settledFrame(setup)).not.toContain("demo.latency")

    await press(setup, "p")
    await frameWhere(setup, showing("demo.latency"))

    expect(await paneRow(setup, "Polling")).toEqual(
      Option.some(expect.stringMatching(/^Polling · demo-app · 3 series/)),
    )
  })

  test("+ and - step the poll interval shown in the pane", async () => {
    const { setup } = await startWithDemoMetrics()

    await press(setup, "+")
    await frameWhere(setup, showing(" · every 1s · "))
    await press(setup, "-")
    await press(setup, "-")
    await frameWhere(setup, showing(" · every 250ms · "))
  })

  test("on a short terminal only the rows that fit are drawn, the window follows the selection, and says where it is", async () => {
    const { setup } = await startWithDemoMetrics({ width: 140, height: 12 })

    await press(setup, "RETURN")

    expect(await AppSession.settledFrame(setup)).toContain("│▾ H demo.latency ")
    expect(await paneRow(setup, "Count")).toEqual(Option.some(expect.stringMatching(/^ {5}Count /)))
    expect(await paneRow(setup, "(50, 75] ms")).toEqual(Option.none())

    await pressRepeatedly(setup, "j", 8)

    expect([await paneRow(setup, "(75, 100] ms"), await paneRow(setup, "demo.latency")]).toEqual([
      Option.some(expect.stringMatching(/^ {5}\(75, 100\] ms /)),
      Option.none(),
    ])
    expect(await AppSession.settledFrame(setup)).toContain("│rows 7–9 of 14 · ↑ 6 above · ↓ 5 below · selected 9 ")
  })

  test("summary quantiles that read the same each keep one row when new values arrive under a new metric", async () => {
    const { setup, scope } = await startApp()
    const port = await startServerFromPane(setup)

    const app = await AppSession.inScope(
      scope,
      MetricsApp.connectMetricsApp(port, [
        MetricsApp.summary("s.latency", [
          [0.5, 11],
          [0.99999, 22],
          [1, 33],
        ]),
      ]),
    )

    await openMetricsPane(setup)
    await frameWhere(setup, showing("s.latency"))
    await press(setup, "RETURN")
    await pressRepeatedly(setup, "j", 3)
    await frameWhere(setup, showing("selected 4"))

    await AppSession.inScope(
      scope,
      app.report([
        MetricsApp.counter("a.first", 1),
        MetricsApp.summary("s.latency", [
          [0.5, 77],
          [0.99999, 88],
          [1, 99],
        ]),
      ]),
    )
    await frameWhere(setup, showing("a.first"))

    expect(
      Function.pipe(
        await paneLines(setup),
        Array.drop(1),
        Array.map((line) => line.replaceAll(/ +/g, " ")),
      ),
    ).toEqual([
      "· C a.first 1",
      "▾ S s.latency 88 (p100)",
      " p50 77",
      " p100 88",
      " p100 99",
      " Count 0",
      " Sum 0",
      " Min n/a",
      " Max n/a",
      "rows 1–9 of 9 · selected 5",
    ])
  })

  describe("at 80x24 the summary line, the rows and the status line fit", () => {
    test("idle, with no app connected", async () => {
      const { setup } = await startApp({ width: 80 })

      await openMetricsPane(setup)

      expect(await AppSession.settledFrame(setup)).toContain("│Idle - no active client · 0 series · every 500ms ")
      expect(await AppSession.settledFrame(setup)).toContain("│Select a connected client in the Clients pane. ")
      expect(await statusRow(setup)).toBe(" q quit  ? help  ctrl+x menu  v view  j/k select  l expand  h collapse")
    })

    test("polling an app that has not answered yet", async () => {
      const { setup, scope } = await startApp({ width: 80 })
      const port = await startServerFromPane(setup)

      await AppSession.inScope(scope, connectRawApp(port, "silent-app"))
      await openMetricsPane(setup)
      await frameWhere(setup, showing("│Polling - waiting for the first reply · silent-app · 0 series · every 500ms"))

      expect(await AppSession.settledFrame(setup)).toContain("│No metrics reported yet. ")
    })

    test("polling an app with metrics", async () => {
      const { setup } = await startWithDemoMetrics({ width: 80 })

      expect(await AppSession.settledFrame(setup)).toMatch(/│▸ H demo\.latency +[\d.]+ ms \(mean\)│/)
      expect(await statusRow(setup)).toBe(" q quit  ? help  ctrl+x menu  v view  j/k select  l expand  h collapse")
    })

    test("paused after a reset", async () => {
      const { setup } = await startWithDemoMetrics({ width: 80 })

      await press(setup, "r")
      await frameWhere(setup, showing("│Paused - press p to resume · demo-app · 0 series · every 500ms"))

      expect(await AppSession.settledFrame(setup)).toContain("│Metrics cleared. ")
    })
  })
})

const demoDebuggee = "../../demo/debuggee.ts"

const spawnDebuggee = async (scope: Scope.Scope) => {
  const debuggee = await AppSession.inScope(scope, spawnInspectable("node", demoDebuggee))

  return debuggee.url.href
}

const pressSequence = async (setup: TestRendererSetup, keys: ReadonlyArray<Key>) => {
  await pressLeader(setup)

  await pressEach(setup, keys)
}

const attachTo = async (setup: TestRendererSetup, url: string) => {
  await pressSequence(setup, ["d", "a"])
  await setup.mockInput.pasteBracketedText(url)
  await settle(setup)
  await press(setup, "RETURN")
}

const showSurface = (setup: TestRendererSetup, key: Key) => pressSequence(setup, ["p", key])

const lacking = (text: string) => (frame: string) => !frame.includes(text)

const debuggeeFrameWhere = (setup: TestRendererSetup, predicate: (frame: string) => boolean) =>
  frameWhere(setup, predicate, debuggeeDeadline())

const squeezed = (row: string) => row.replaceAll(/(\S) {2,}/g, "$1  ").trimEnd()

const showingRow = (text: string) => (frame: string) =>
  Function.pipe(
    frame,
    String.split("\n"),
    Array.some((row) => squeezed(row).includes(text)),
  )

const debugRows = async (setup: TestRendererSetup) => Array.map(await paneRows(setup), squeezed)

const debugRow = async (setup: TestRendererSetup, text: string) =>
  Array.findFirst(await debugRows(setup), (row) => row.includes(text))

const detailsOf = async (setup: TestRendererSetup, title: string) =>
  Array.map(await framedPaneRows(setup, title), squeezed)

const debuggeeTest = (name: string, run: () => Promise<void>) =>
  test(name, run, Duration.toMillis(Duration.seconds(30)))

const selectedPaneRow = async (setup: TestRendererSetup) => {
  const rows = await frameRows(setup)

  return Function.pipe(
    (await AppSession.settledSpans(setup)).lines,
    Array.map((line, index) =>
      Array.some(
        line.spans,
        (textSpan) => Equal.equals(textSpan.bg.toInts(), selectedBackground) && textSpan.text.trim() !== "",
      )
        ? paneContent(rows[index] ?? "")
        : Option.none(),
    ),
    Array.getSomes,
    Array.findFirst(() => true),
  )
}

const pressTimes = async (setup: TestRendererSetup, key: Key, times: number): Promise<void> => {
  if (times < 1) {
    return
  }

  await press(setup, key)
  await pressTimes(setup, key, times - 1)
}

const moveCursorTo = async (setup: TestRendererSetup, matches: (row: string) => boolean) => {
  const rows = await paneRows(setup)
  const current = Option.match(await selectedPaneRow(setup), { onNone: () => 0, onSome: (row) => rows.indexOf(row) })
  const steps = rows.findIndex(matches) - current

  await pressTimes(setup, steps > 0 ? "j" : "k", Math.abs(steps))
}

const pausedSession = EffectDebugger.DebuggeeState.Paused({ reason: "other", location: Option.none() })

const disconnected = (method: string) =>
  Effect.fail(
    InspectorClient.InspectorError.make({
      reason: InspectorClient.InspectorDisconnected.make({ method, cause: Option.none() }),
    }),
  )

const disconnectedSession: EffectDebugger.DebugSession = {
  dialect: "Cdp",
  state: Stream.never,
  pause: Effect.void,
  resume: Effect.void,
  context: disconnected("Runtime.evaluate"),
  spanStack: disconnected("Runtime.evaluate"),
  fibers: disconnected("Runtime.evaluate"),
  children: () => disconnected("Runtime.getProperties"),
  interruptFiber: () => disconnected("Runtime.evaluate"),
  pauseOnDefects: Effect.succeed(false),
  setPauseOnDefects: (enabled) => Effect.succeed(enabled),
  takePauseReveal: disconnected("Runtime.evaluate"),
}

const debugging = (
  attach: Effect.Effect<"Cdp", EffectDebugger.DebuggerAlreadyAttached | EffectDebugger.InstrumentationConflict>,
  debuggee: {
    readonly state?: EffectDebugger.DebuggeeState | undefined
    readonly detach?: Effect.Effect<void> | undefined
    readonly session?: EffectDebugger.DebugSession | undefined
  } = {},
): AppLayer => {
  const {
    state = EffectDebugger.DebuggeeState.Running(),
    detach = Effect.void,
    session = disconnectedSession,
  } = debuggee

  return debugThrough(
    CurrentSession.of({
      attach: Effect.fn("CurrentSession.attach")(() =>
        attach.pipe(Effect.as({ ...session, state: Stream.make(state).pipe(Stream.concat(Stream.never)) })),
      ),
      detach,
    }),
  ).pipe(Layer.provideMerge(appLayerOn(0)))
}

const refusingSession: EffectDebugger.DebugSession = {
  dialect: "Cdp",
  state: Stream.never,
  pause: Effect.fail(
    InspectorClient.InspectorError.make({
      reason: InspectorClient.InspectorTimedOut.make({ method: "Debugger.pause", timeout: Duration.seconds(5) }),
    }),
  ),
  resume: Effect.fail(
    InspectorClient.InspectorError.make({
      reason: InspectorClient.InspectorCommandFailed.make({
        method: "Debugger.resume",
        code: Option.some(-32_000),
        detail: Option.some("Can only perform operation while paused"),
      }),
    }),
  ),
  context: Effect.succeed([]),
  spanStack: Effect.succeed([]),
  fibers: Effect.succeed([
    {
      id: EffectDebugger.FiberId.make(7),
      current: true,
      interruptible: true,
      interrupted: false,
      children: [],
      firstSeenAt: DateTime.makeUnsafe(0),
      seenFor: Duration.seconds(1),
      span: Option.some("demo.order"),
      location: Option.some({ path: "/app/src/order.ts", line: 12, column: 5 }),
      attributes: [{ name: "order.id", value: EffectDebugger.RemoteValue.Primitive({ display: "42" }) }],
    },
  ]),
  children: () => Effect.succeed([]),
  interruptFiber: (fiberId) => Effect.fail(EffectDebugger.FiberNotFound.make({ fiberId })),
  pauseOnDefects: Effect.succeed(false),
  setPauseOnDefects: (enabled) => Effect.succeed(enabled),
  takePauseReveal: Effect.succeed({ location: Option.none(), values: [] }),
}

const failingPanes = (state: EffectDebugger.DebuggeeState) =>
  debugging(Effect.succeed("Cdp"), { state, session: refusingSession })

describe("debug surfaces", () => {
  test("ctrl+x d opens the Debug menu with attach, detach, pause or resume, and pause on defects", async () => {
    const { setup } = await startApp()

    await pressSequence(setup, ["d"])

    const frame = await AppSession.settledFrame(setup)

    expect(frame).toContain("│ a  Attach Debug Session Client ")
    expect(frame).toContain("│ d  Detach Debug Session ")
    expect(frame).toContain("│ p  Pause or Resume ")
    expect(frame).toContain("│ e  Toggle Pause on Defects ")
  })

  test("each debug surface explains how to attach while no session is attached", async () => {
    const { setup } = await startApp()

    await showSurface(setup, "x")

    expect(await titleRow(setup)).toContain("┌─ Effect Context ─")
    expect((await debugRows(setup))[0]).toBe("No debug session. Attach with ctrl+x d a.")
    expect(Array.take(await detailsOf(setup, "Selected service"), 4)).toEqual([
      "No debug session",
      "Start your program with node --inspect or",
      "bun --inspect, then attach.",
      "Attach · ctrl+x d a",
    ])
  })

  debuggeeTest("attaching shows the paused fiber's services, spans and fibers, and resuming clears them", async () => {
    const { setup, scope } = await startApp({ width: 140, height: 30 })
    const url = await spawnDebuggee(scope)

    await attachTo(setup, url)
    await showSurface(setup, "x")
    await debuggeeFrameWhere(setup, showingRow("@markvella/efftui/demo/debuggee/In… Object"))
    await debuggeeFrameWhere(setup, showingRow("(current)"))
    await debuggeeFrameWhere(setup, showing("Paused (other) at debuggee.ts:12:3."))

    expect(await statusRow(setup)).toStartWith(" ● debug paused │ ")
    expect(await titleRow(setup)).toContain("┌─ Effect Context · paused fiber ─")
    expect((await debugRows(setup))[0]).toBe("Paused (other) at debuggee.ts:12:3. Resume with ctrl+x d p.")
    expect(Array.take(await detailsOf(setup, "Selected service"), 2)).toEqual([
      "@markvella/efftui/demo/debuggee/Inventory",
      "A service in the paused fiber's context.",
    ])
    expect((await detailsOf(setup, "Selected service"))[6]).toMatch(/^Fiber {2}Fiber#\d+ \(current\)$/)

    await showSurface(setup, "s")
    await debuggeeFrameWhere(setup, showingRow("demo.restock  debuggee.ts:"))

    expect(await debugRow(setup, "demo.restock")).toEqual(Option.some("▸ demo.restock  debuggee.ts:16:10"))
    expect(await debugRow(setup, "demo.order")).toEqual(Option.some("▸ demo.order  debuggee.ts:17:10"))

    await showSurface(setup, "f")
    await debuggeeFrameWhere(setup, showingRow("(current)  demo.restock"))

    expect(await titleRow(setup)).toMatch(/┌─ Fibers · \d+ tracked ─/)

    await pressSequence(setup, ["d", "p"])
    await debuggeeFrameWhere(setup, showing("Running. Pause with ctrl+x d p, or wait for a debugger statement."))

    expect(await AppSession.settledFrame(setup)).not.toContain("Fiber#")
    expect((await debugRows(setup))[3]).toBe("Pause to inspect the fibers the debugger tracks.")
    expect(await statusRow(setup)).toStartWith(" ● debug running │ ")
  })

  debuggeeTest(
    "a defect pause reads the same on all four debug sections, and each says what the defect means for it",
    async () => {
      const { setup, scope } = await startApp({ width: 160, height: 40 })
      const url = await spawnDebuggee(scope)

      await attachTo(setup, url)
      await showSurface(setup, "b")
      await debuggeeFrameWhere(setup, showing("Paused (other) at debuggee.ts:12:3."))
      await debuggeeFrameWhere(setup, showing("☐ Pause debug on defects"))
      await press(setup, "RETURN")
      await debuggeeFrameWhere(setup, showing("☑ Pause debug on defects"))
      await pressSequence(setup, ["d", "p"])
      await debuggeeFrameWhere(setup, showingRow("Fiber Defect  Error: demo defect: stock went negative"))

      const notices = await Array.reduce(
        ["x", "s", "f", "b"] as const,
        Promise.resolve(Array.empty<string>()),
        async (shown, key) => {
          const before = await shown

          await showSurface(setup, key)
          await debuggeeFrameWhere(setup, showing("Paused on a defect"))

          return [...before, (await debugRows(setup))[0] ?? ""]
        },
      )

      await showSurface(setup, "s")

      const stack = await debugRows(setup)

      await showSurface(setup, "f")

      expect(Array.dedupe(notices)).toEqual([
        expect.stringMatching(/^Paused on a defect raised at debuggee\.ts:20:\d+\. Resume with ctrl\+x d p\.$/),
      ])
      expect(stack.slice(3, 5)).toEqual(["", "No open spans: the spans the dying fiber opened have ended."])
      expect((await detailsOf(setup, "Selected fiber"))[1]).toBe("The fiber that raised the defect.")
    },
  )

  debuggeeTest("hundreds of fibers scroll in the Fibers pane with an honest row window", async () => {
    const { setup, scope } = await startApp({ width: 80, height: 24 })
    const debuggee = await AppSession.inScope(scope, spawnInspectable("node", "many-fibers-program.ts"))

    await attachTo(setup, debuggee.url.href)
    await showSurface(setup, "f")
    await debuggeeFrameWhere(setup, showing(" tracked ─"))
    await debuggeeFrameWhere(setup, showing("selected "))

    // The cursor starts on the program's current fiber, which can be last when the attach lands while the program starts.
    const before = (await frameRows(setup))[16] ?? ""
    const start = Number(/ selected (\d+)/.exec(before)?.[1])
    const total = Number(/ of (\d+)/.exec(before)?.[1])
    const down = start * 2 < total

    await pressTimes(setup, down ? "j" : "k", 12)

    const after = (await frameRows(setup))[16]

    expect(after).toMatch(/^│rows \d+–\d+ of \d{3} · ↑ \d+ above · ↓ \d+ below · selected \d+ +│$/)
    expect(after).toContain(` of ${total} `)
    expect(after).toContain(` selected ${down ? start + 12 : start - 12} `)
    expect(await titleRow(setup)).toMatch(/^┌─ Fibers · \d{3} tracked ─/)
    expect(await selectedPaneRow(setup)).not.toEqual(Option.none())
  })

  debuggeeTest("x on the Fibers pane interrupts the fiber under the cursor", async () => {
    const { setup, scope } = await startApp({ width: 140, height: 30 })
    const url = await spawnDebuggee(scope)

    await attachTo(setup, url)
    await showSurface(setup, "f")
    await debuggeeFrameWhere(setup, showingRow("(current)  demo.restock"))

    expect((await selectedPaneRow(setup)).pipe(Option.map(squeezed))).toEqual(
      await debugRow(setup, "(current)  demo.restock"),
    )

    await press(setup, "RETURN")
    await debuggeeFrameWhere(setup, showingRow("Interrupted  false"))

    const heartbeat = Array.findFirst(await debugRows(setup), (row) =>
      /^ {2}▸ Fiber#\d+ {2}demo\.heartbeat$/.test(row),
    ).pipe(
      Option.map((row) => row.trim().replace("▸ ", "").replace("  demo.heartbeat", "")),
      Option.getOrElse(() => "no child fiber"),
    )

    await moveCursorTo(setup, (row) => squeezed(row) === `  ▸ ${heartbeat}  demo.heartbeat`)
    await press(setup, "x")
    await debuggeeFrameWhere(
      setup,
      (frame) => showingRow("(current)  demo.restock")(frame) && lacking(`${heartbeat} `)(frame),
    )

    expect(Array.filter(await debugRows(setup), (row) => row.includes(`${heartbeat} `))).toEqual([])
    expect(await selectedPaneRow(setup)).not.toEqual(Option.none())
    expect(Array.filter(await debugRows(setup), (row) => row.endsWith("Interrupted  false"))).toHaveLength(1)
    expect(await statusRow(setup)).toStartWith(" ● debug paused │ ")
  })

  debuggeeTest("enter on a span expands its attributes in the Span Stack pane", async () => {
    const { setup, scope } = await startApp({ width: 140, height: 30 })
    const url = await spawnDebuggee(scope)

    await attachTo(setup, url)
    await showSurface(setup, "s")
    await debuggeeFrameWhere(setup, showingRow("demo.restock  debuggee.ts:"))
    await press(setup, "RETURN")

    expect(await debugRow(setup, "demo.restock")).toEqual(Option.some("▾ demo.restock  debuggee.ts:16:10"))
    expect(await debugRow(setup, "restock.sku")).toEqual(Option.some('    restock.sku  "kettle-01"'))
    expect(await debugRow(setup, "restock.quantity")).toEqual(Option.some("    restock.quantity  12"))
  })

  debuggeeTest("at 80x24 a tree taller than the pane scrolls with the cursor inside the pane's border", async () => {
    const { setup, scope } = await startApp({ width: 80, height: 24 })
    const url = await spawnDebuggee(scope)

    await attachTo(setup, url)
    await showSurface(setup, "x")
    await debuggeeFrameWhere(setup, showingRow("▸ effect/Tracer/ParentSpan  NativeSpan"))
    await press(setup, "RETURN")
    await debuggeeFrameWhere(setup, showing("warehouse"))
    await moveCursorTo(setup, (row) => row.includes("effect/Tracer/ParentSpan"))
    await press(setup, "RETURN")
    await debuggeeFrameWhere(setup, showingRow('name  "demo.restock"'))

    await pressEach(setup, Array.replicate("j", 40))

    expect((await frameRows(setup))[17]).toMatch(/^└─+┘$/)
    expect((await frameRows(setup))[16]).toMatch(/^│rows \d+–\d+ of \d+ · ↑ \d+ above · selected \d+ +│$/)
    expect(await selectedPaneRow(setup)).not.toEqual(Option.none())
    expect(await AppSession.settledFrame(setup)).not.toContain("@markvella/efftui/demo/debuggee")
  })

  test("an address that is not a ws:// URL fails in the pane and the status line", async () => {
    const { setup } = await startApp()

    await attachTo(setup, "localhost:9229")
    await showSurface(setup, "b")
    await frameWhere(setup, showing("debug failed"))

    expect([(await debugRows(setup))[0], ...Array.take(await detailsOf(setup, "Selected value"), 6)]).toEqual([
      "The debug session failed.",
      "Debug session failed",
      "Use the ws:// or wss:// inspector URL printed",
      "by node --inspect or bun --inspect",
      "Start your program with node --inspect or",
      "bun --inspect, then attach.",
      "Attach · ctrl+x d a",
    ])
    expect(await statusRow(setup)).toStartWith(" ● debug failed │ ")
  })

  test("a debugger conflict asks to free the program instead of starting one", async () => {
    const { setup } = await startApp({
      layer: EffectDebugger.DebuggerAlreadyAttached.make({}).pipe(Effect.fail, debugging),
    })

    await attachTo(setup, "ws://127.0.0.1:9229/debuggee")
    await showSurface(setup, "b")
    await frameWhere(setup, showing("debug failed"))

    expect([(await debugRows(setup))[0], ...Array.take(await detailsOf(setup, "Selected value"), 5)]).toEqual([
      "The debug session failed: another debugger is attached to the debuggee.",
      "Debug session failed",
      "another debugger is attached to the debuggee",
      "Close the other debugger",
      "attached to your program, then attach again.",
      "Attach · ctrl+x d a",
    ])
  })

  test("an instrumentation conflict asks to restart the program instead of closing another debugger", async () => {
    const conflict = EffectDebugger.InstrumentationConflict.make({
      reason: EffectDebugger.ForeignInstrumentation.make({
        owner: Option.some("legacy-tool"),
        version: Option.some(0),
      }),
    })

    const { setup } = await startApp({ width: 160, height: 24, layer: conflict.pipe(Effect.fail, debugging) })

    await attachTo(setup, "ws://127.0.0.1:9229/debuggee")
    await showSurface(setup, "b")
    await frameWhere(setup, showing("debug failed"))

    expect([(await debugRows(setup))[0], ...Array.take(await detailsOf(setup, "Selected value"), 6)]).toEqual([
      "The debug session failed.",
      "Debug session failed",
      "another Effect instrumentation is installed in the",
      "debuggee (owner legacy-tool, version 0)",
      "Restart your program without the other Effect tool,",
      "then attach again.",
      "Attach · ctrl+x d a",
    ])
  })

  test("a pane whose capture fails says why in the pane", async () => {
    const { setup } = await startApp({ layer: debugging(Effect.succeed("Cdp"), { state: pausedSession }) })

    await attachTo(setup, "ws://127.0.0.1:9229/debuggee")
    await showSurface(setup, "f")
    await frameWhere(setup, showing("the debuggee disconnected during Runtime.evaluate"))
    await frameWhere(setup, showing("defect check failed"))

    expect([
      ...Array.take(await debugRows(setup), 4),
      ...Array.take(await detailsOf(setup, "Selected fiber"), 3),
    ]).toEqual([
      "Paused (other); defect check failed. Resume with ctrl+x d p.",
      "Agent control off. Allow with ctrl+x d g.",
      "",
      "the debuggee disconnected during Runtime.evaluate",
      "Could not read the fibers",
      "the debuggee disconnected during",
      "Runtime.evaluate",
    ])
  })

  test.each([
    {
      action: "resume",
      state: pausedSession,
      notice: "Paused (other). Resume with ctrl+x d p.",
      problem: ["Debugger.resume was refused (code -32000): Can only perform operation while paused"],
    },
    {
      action: "pause",
      state: EffectDebugger.DebuggeeState.Running(),
      notice: "Running. Pause with ctrl+x d p, or wait for a debugger statement.",
      problem: [
        "pause got no answer within 5s; whether it acted is unknown. Check debugger state and",
        "the fiber list before another command",
      ],
    },
  ])("a refused $action shows the failure under the session notice", async (given) => {
    const { setup } = await startApp({ layer: failingPanes(given.state) })

    await attachTo(setup, "ws://127.0.0.1:9229/debuggee")
    await showSurface(setup, "b")
    await frameWhere(setup, showing(given.notice))
    await pressSequence(setup, ["d", "p"])
    await frameWhere(setup, showing(given.problem[0]))

    expect(Array.take(await paneRows(setup), 2 + given.problem.length)).toEqual([
      given.notice,
      "Agent control off. Allow with ctrl+x d g.",
      ...given.problem,
    ])
  })

  test("x on an untracked fiber asks to check the fiber list in the Fibers pane", async () => {
    const { setup } = await startApp({ layer: failingPanes(pausedSession) })

    await attachTo(setup, "ws://127.0.0.1:9229/debuggee")
    await showSurface(setup, "f")
    await frameWhere(setup, showingRow("Fiber#7 (current)  demo.order"))
    await press(setup, "x")
    await frameWhere(setup, showing("fiber #7 is not tracked; check the current fiber list before choosing a fiber to"))

    expect(Array.take(await debugRows(setup), 6)).toEqual([
      "Paused (other). Resume with ctrl+x d p.",
      "Agent control off. Allow with ctrl+x d g.",
      "",
      "fiber #7 is not tracked; check the current fiber list before choosing a fiber to",
      "interrupt",
      "▸ Fiber#7 (current)  demo.order",
    ])
  })

  test("y on the Fibers pane copies the fiber's span, and o hands that span's location to the editor", async () => {
    const { setup } = await startApp({ layer: failingPanes(pausedSession) })

    await attachTo(setup, "ws://127.0.0.1:9229/debuggee")
    await showSurface(setup, "f")
    await frameWhere(setup, showingRow("Fiber#7 (current)  demo.order"))
    await press(setup, "y")

    const copied = await noticeRow(setup)

    await press(setup, "o")

    expect([copied, await noticeRow(setup)]).toEqual([
      " Copied Fiber#7 (current): demo.order",
      " No editor: set $VISUAL or $EDITOR before starting efftui",
    ])
  })

  test("enter on a fiber's span attribute that holds an object opens its fields", async () => {
    const order = {
      name: "order",
      value: EffectDebugger.RemoteValue.Reference({
        display: "Object",
        objectId: EffectDebugger.RemoteObjectId.make("order-1"),
      }),
    }

    const { setup } = await startApp({
      layer: debugging(Effect.succeed("Cdp"), {
        state: pausedSession,
        session: {
          ...refusingSession,
          fibers: refusingSession.fibers.pipe(Effect.map(Array.map((fiber) => ({ ...fiber, attributes: [order] })))),
          children: (objectId) =>
            Effect.succeed(
              objectId === "order-1"
                ? [{ name: "id", value: EffectDebugger.RemoteValue.Primitive({ display: "42" }) }]
                : [],
            ),
        },
      }),
    })

    await attachTo(setup, "ws://127.0.0.1:9229/debuggee")
    await showSurface(setup, "f")
    await frameWhere(setup, showingRow("Fiber#7 (current)  demo.order"))
    await press(setup, "RETURN")
    await moveCursorTo(setup, (row) => squeezed(row).includes("order  Object"))
    await press(setup, "RETURN")
    await frameWhere(setup, showingRow("id  42"))

    expect((await debugRows(setup)).slice(8, 10)).toEqual(["  ▾ order  Object", "      id  42"])
  })

  test.each([
    {
      pane: "Effect Context",
      key: "x" as const,
      row: "demo/Inventory  Object",
      notices: [" Copied demo/Inventory: Object", " Services have no source location"],
    },
    {
      pane: "Breakpoints",
      key: "b" as const,
      row: "Pause debug on defects",
      notices: [" Nothing to copy here", " No editor: set $VISUAL or $EDITOR before starting efftui"],
    },
  ])("y and o on the $pane pane copy the row and reveal what the pane can locate", async (given) => {
    const { setup } = await startApp({
      layer: debugging(Effect.succeed("Cdp"), {
        state: pausedSession,
        session: {
          ...refusingSession,
          context: Effect.succeed([
            { name: "demo/Inventory", value: EffectDebugger.RemoteValue.Primitive({ display: "Object" }) },
          ]),
          takePauseReveal: Effect.succeed({
            location: Option.some({ path: "/app/src/order.ts", line: 20, column: 3 }),
            values: [],
          }),
        },
      }),
    })

    await attachTo(setup, "ws://127.0.0.1:9229/debuggee")
    await showSurface(setup, given.key)
    await frameWhere(setup, showingRow(given.row))
    await press(setup, "y")

    const copied = await noticeRow(setup)

    await press(setup, "o")

    expect([copied, await noticeRow(setup)]).toEqual([...given.notices])
  })

  test("y on a span in the Span Stack copies its whole location, and o hands that location to the editor", async () => {
    const locatedSpan = EffectDebugger.SpanFrame.Span({
      spanId: "order",
      traceId: "trace",
      name: "demo.order",
      location: Option.some({ path: "/app/src/order.ts", line: 16, column: 10 }),
      attributes: [],
    })

    const { setup } = await startApp({
      layer: debugging(Effect.succeed("Cdp"), {
        state: pausedSession,
        session: {
          ...refusingSession,
          spanStack: Effect.succeed([locatedSpan]),
        },
      }),
    })

    await attachTo(setup, "ws://127.0.0.1:9229/debuggee")
    await showSurface(setup, "s")
    await frameWhere(setup, showingRow("demo.order  order.ts:16:10"))
    await press(setup, "y")

    const copied = await noticeRow(setup)

    await press(setup, "o")

    expect([copied, await noticeRow(setup)]).toEqual([
      " Copied the location of demo.order: /app/src/order.ts:16:10",
      " No editor: set $VISUAL or $EDITOR before starting efftui",
    ])
  })

  test("the attach prompt keeps its keys to itself: q types into the URL instead of quitting", async () => {
    const { setup, app } = await startApp()

    await pressSequence(setup, ["d", "a"])
    await setup.mockInput.typeText("ws://q")
    await settle(setup)

    expect(AppSession.hasQuit(app)).toBe(false)
    expect(await AppSession.settledFrame(setup)).toContain("ws://q")
    expect(await statusRow(setup)).toBe(" enter attach  esc cancel")

    await pressEscape(setup)

    expect(await AppSession.settledFrame(setup)).not.toContain("Attach Debug Session")
  })

  test.each([
    {
      debug: "attaching",
      layer: () => debugging(Effect.never),
      detach: false,
      focus: "main",
      segment: "debug attaching",
      row: " ● debug attaching │ q quit  ? help  ctrl+x menu  j/k select  s start/stop",
    },
    {
      debug: "attaching",
      layer: () => debugging(Effect.never),
      detach: false,
      focus: "details",
      segment: "debug attaching",
      row: " ● debug attaching │ q quit  ? help  ctrl+x menu  j/k scroll  y copy  o location",
    },
    {
      debug: "running",
      layer: () => debugging(Effect.succeed("Cdp")),
      detach: false,
      focus: "main",
      segment: "debug running",
      row: " ● debug running │ q quit  ? help  ctrl+x menu  j/k select  s start/stop",
    },
    {
      debug: "running",
      layer: () => debugging(Effect.succeed("Cdp")),
      detach: false,
      focus: "details",
      segment: "debug running",
      row: " ● debug running │ q quit  ? help  ctrl+x menu  j/k scroll  y copy  o location",
    },
    {
      debug: "paused",
      layer: () => debugging(Effect.succeed("Cdp"), { state: pausedSession }),
      detach: false,
      focus: "main",
      segment: "debug paused",
      row: " ● debug paused │ q quit  ? help  ctrl+x menu  j/k select  s start/stop",
    },
    {
      debug: "paused",
      layer: () => debugging(Effect.succeed("Cdp"), { state: pausedSession }),
      detach: false,
      focus: "details",
      segment: "debug paused",
      row: " ● debug paused │ q quit  ? help  ctrl+x menu  j/k scroll  y copy  o location",
    },
    {
      debug: "detaching",
      layer: () =>
        debugging(Effect.succeed("Cdp"), { state: EffectDebugger.DebuggeeState.Running(), detach: Effect.never }),
      detach: true,
      focus: "main",
      segment: "debug detaching",
      row: " ● debug detaching │ q quit  ? help  ctrl+x menu  j/k select  s start/stop",
    },
    {
      debug: "detaching",
      layer: () =>
        debugging(Effect.succeed("Cdp"), { state: EffectDebugger.DebuggeeState.Running(), detach: Effect.never }),
      detach: true,
      focus: "details",
      segment: "debug detaching",
      row: " ● debug detaching │ q quit  ? help  ctrl+x menu  j/k scroll  y copy  o location",
    },
    {
      debug: "failed",
      layer: () => EffectDebugger.DebuggerAlreadyAttached.make({}).pipe(Effect.fail, debugging),
      detach: false,
      focus: "main",
      segment: "debug failed",
      row: " ● debug failed │ q quit  ? help  ctrl+x menu  j/k select  s start/stop",
    },
    {
      debug: "failed",
      layer: () => EffectDebugger.DebuggerAlreadyAttached.make({}).pipe(Effect.fail, debugging),
      detach: false,
      focus: "details",
      segment: "debug failed",
      row: " ● debug failed │ q quit  ? help  ctrl+x menu  j/k scroll  y copy  o location",
    },
  ])(
    "at 80 columns with the debug session $debug and the $focus focused, the status line keeps quit, help and the leader",
    async (given) => {
      const { setup } = await startApp({ width: 80, height: 24, layer: given.layer() })

      await attachTo(setup, "ws://127.0.0.1:9229/debuggee")

      if (given.detach) {
        await pressSequence(setup, ["d", "d"])
      }

      if (given.focus === "details") {
        await press(setup, "TAB")
      }

      await frameWhere(setup, showing(given.segment))

      expect(await statusRow(setup)).toBe(given.row)
    },
  )

  test("at 76 columns with twelve apps and a paused session, the header alone carries the server and client summary", async () => {
    const layer = attachedTo(disconnectedSession, { state: pausedSession, pauseOnDefects: false }).pipe(
      Layer.provideMerge(serving(DevToolsDomain.ServerStatus.Listening({ port: 34_437 }), twelveApps)),
    )

    const { setup } = await startApp({ width: 76, height: 24, layer })

    await attachTo(setup, "ws://127.0.0.1:9229/debuggee")
    await frameWhere(setup, showing("debug paused"))

    expect([await appStatusRow(setup), await statusRow(setup)]).toEqual([
      " efftui  app-1 · server listening on :34437 · 12 clients",
      " ● debug paused │ q quit  ? help  ctrl+x menu  j/k select  s start/stop",
    ])
  })
})

const waterfallTitle = async (setup: TestRendererSetup) =>
  Array.findFirst(await frameRows(setup), (row) => row.startsWith("┌─ Waterfall · ")).pipe(
    Option.map((row) => row.slice(3).split(" ─")[0] ?? ""),
    Option.getOrElse(() => ""),
  )

const waterfall = async (setup: TestRendererSetup) => framedPaneRows(setup, await waterfallTitle(setup))

const selectedSpan = (setup: TestRendererSetup) => framedPaneRows(setup, "Selected span")

const withoutBars = (rows: ReadonlyArray<string>) => Array.map(rows, (row) => row.replace(/ *[▏▎▍▌▋▊▉█].*$/, ""))

const spaced = (rows: ReadonlyArray<string>) => Array.map(rows, (row) => row.replaceAll(/(\S) {2,}/g, "$1  ").trimEnd())

const spansOnLineWith = async (setup: TestRendererSetup, text: string) =>
  Option.fromNullishOr(
    (await AppSession.settledSpans(setup)).lines.find((line) =>
      Array.some(line.spans, (textSpan) => textSpan.text.includes(text)),
    )?.spans,
  )

const succeededBar: Rgba = [158, 206, 106, 255]

const showWaterfallOf = async (
  layer: AppLayer,
  size: { readonly width: number; readonly height: number } = { width: 160, height: 40 },
) => {
  const { setup, scope } = await startApp({ ...size, layer })

  await openEffectTracer(setup)
  await frameWhere(setup, showing("▸ checkout"))

  return { setup, scope }
}

describe("tracer waterfall view", () => {
  test("at 80 columns with no spans yet, the Waterfall says each trace's spans will show on its own time axis", async () => {
    const { setup } = await startApp({ width: 80 })

    await openEffectTracer(setup)

    expect([await waterfallTitle(setup), Array.take(await waterfall(setup), 3)]).toEqual([
      "Waterfall · all traces",
      [
        "0 traces · 0 spans · following · t one trace",
        "No spans yet.",
        "Each trace's spans appear here as bars on its own time axis.",
      ],
    ])
  })

  test("at 160 x 40 it opens on the newest trace with each span's duration, outcome and bar under a ruler, and its root's facts beside", async () => {
    const { setup } = await showWaterfallOf(checkoutAtFourMillis)

    expect([
      await waterfallTitle(setup),
      spaced(Array.take(await waterfall(setup), 4)),
      (await waterfall(setup)).at(-1),
    ]).toEqual([
      "Waterfall · checkout · trace-1",
      [
        "trace 1 of 2 · 3 spans · 0–4.00ms · following · t all traces",
        "",
        "Operation  Duration  Outcome  ▏0ms  ▏1ms  ▏2ms  ▏3ms",
        `▸ checkout  4.00ms+  RUNNING  ${"█".repeat(37)}`,
      ],
      "rows 1–1 of 1 · selected 1",
    ])
    expect(spaced(Array.take(await selectedSpan(setup), 2))).toEqual(["checkout", "RUNNING · 4.00ms+"])
    expect(await statusRow(setup)).toBe(
      " q quit  ? help  ctrl+x menu  v view  j/k select  +/- zoom  </> pan  0 fit  f follow  t trace  y copy  o location  tab/shift+tab pane  [/] section",
    )
  })

  test("l opens the trace into bars for each span, j selects a failed child whose error, timing and attributes show beside, and h closes it", async () => {
    const { setup } = await showWaterfallOf(checkoutAtFourMillis)

    await press(setup, "j")
    await press(setup, "l")

    const opened = spaced(withoutBars(Function.pipe(await waterfall(setup), Array.drop(3), Array.take(4))))

    await press(setup, "j")
    await press(setup, "j")

    const charge = spaced(await selectedSpan(setup))

    await press(setup, "h")
    await press(setup, "h")

    expect([opened, Array.take(charge, 10), Array.takeRight(Array.filter(charge, String.isNonEmpty), 3)]).toEqual([
      [
        "▾ checkout  4.00ms+  RUNNING",
        "  · auth  800.00µs  OK",
        "  · charge  1.50ms  FAILED",
        "  · render  1.40ms+  RUNNING",
      ],
      [
        "charge",
        "FAILED · 1.50ms · Error",
        "",
        "Outcome",
        "Error: card declined",
        "",
        "Timing",
        "start  +1.00ms from trace root",
        "end  +2.50ms from trace root",
        "",
      ],
      ["parent  checkout", "Attributes · 1", "payment.provid…  stripe"],
    ])
    expect(spaced(Function.pipe(await waterfall(setup), Array.drop(3), Array.take(2)))).toEqual([
      `▸ checkout  4.00ms+  RUNNING  ${"█".repeat(37)}`,
      "",
    ])
  })

  test("+ zooms in around the selected span and says so with the window, the ruler relabels, and 0 fits the whole trace again", async () => {
    const { setup } = await showWaterfallOf(checkoutAtFourMillis)

    await press(setup, "j")
    await press(setup, "+")

    const zoomed = [(await waterfall(setup))[0], spaced(await waterfall(setup)).at(2)]

    await press(setup, "+")
    await press(setup, "0")

    expect([zoomed, [(await waterfall(setup))[0], spaced(await waterfall(setup)).at(2)]]).toEqual([
      [
        "trace 1 of 2 · 3 spans · 0–2.00ms of 0–4.00ms · zoomed · not following · t all traces",
        "Operation  Duration  Outcome  ▏0ms  ▏0.5ms  ▏1ms  ▏1.5ms",
      ],
      [
        "trace 1 of 2 · 3 spans · 0–4.00ms · following · t all traces",
        "Operation  Duration  Outcome  ▏0ms  ▏1ms  ▏2ms  ▏3ms",
      ],
    ])
  })

  for (const { width, height, expectedSummary } of [
    {
      width: 120,
      height: 35,
      expectedSummary: "trace 143/500 · 1 span · zoomed 0–121ms of 0–242ms · follow off",
    },
    {
      width: 80,
      height: 24,
      expectedSummary: "trace 143/500 · 1 span · zoomed 0–121ms of 0–242ms · follow off · t all traces",
    },
  ]) {
    test(`at ${width} x ${height} a zoomed trace far down 500 keeps its whole window, bounds and follow state in the summary`, async () => {
      const roots = Array.makeBy(500, (index) =>
        TracerFixtures.span({
          spanId: `root-${index}`,
          traceId: `trace-${index}`,
          name: `root-${index}`,
          status: TracerFixtures.succeededBetween(
            afterCheckoutStart(index * 1000),
            afterCheckoutStart(index * 1000 + 241_800),
          ),
        }),
      )

      const { setup } = await startApp({ width, height, layer: withSpans(roots) })

      await openTracer(setup)
      await frameWhere(setup, showing("Tree · newest first"))
      await AppSession.pressInOneRead(setup, "j".repeat(142))
      await openEffectTracer(setup)
      await frameWhere(setup, showing("Waterfall · root-357"))
      await press(setup, "+")
      await frameWhere(setup, showing("zoomed"))

      expect((await waterfall(setup))[0]).toBe(expectedSummary)
    })
  }

  test("t shows every trace on one axis and t again the selected span's trace, and enter says the reported attributes have no usable location", async () => {
    const { setup } = await showWaterfallOf(checkoutAtFourMillis)

    await press(setup, "t")

    const everyTrace = [await waterfallTitle(setup), spaced(Array.take(await waterfall(setup), 5))]

    await press(setup, "k")
    await press(setup, "t")
    await press(setup, "RETURN")

    expect([everyTrace, await waterfallTitle(setup), (await waterfall(setup))[0], await noticeRow(setup)]).toEqual([
      [
        "Waterfall · all traces",
        [
          "2 traces · 4 spans · 0–4.00ms · following · t one trace",
          "",
          "Operation  Duration  Outcome  ▏0ms  ▏1ms  ▏2ms  ▏3ms",
          "· poll  500.00µs  OK  ▎███▉",
          `▸ checkout  4.00ms+  RUNNING  ${"█".repeat(37)}`,
        ],
      ],
      "Waterfall · poll · trace-1",
      "trace 2 of 2 · 1 span · 0–500µs · following · t all traces",
      " poll has no usable source location in its reported attributes",
    ])
  })

  test("the trace a Tree selection names is the one the Waterfall opens on until t chooses, and the choice outlasts a view switch", async () => {
    const { setup } = await startApp({ width: 160, height: 40, layer: checkoutAtFourMillis })

    await openTracer(setup)
    await frameWhere(setup, showing("Tree · newest first"))
    await press(setup, "j")
    await openEffectTracer(setup)
    await frameWhere(setup, showing("· poll"))

    const fromTree = await waterfallTitle(setup)

    await press(setup, "t")
    await press(setup, "v")
    await press(setup, "v", { shift: true })

    expect([fromTree, await waterfallTitle(setup)]).toEqual(["Waterfall · poll · trace-1", "Waterfall · all traces"])
  })

  test("the Waterfall opens on the span the Tree selected, with its trace opened to it, and keeps a span chosen in it across a view switch", async () => {
    const { setup } = await startApp({ width: 160, height: 40, layer: checkoutAtFourMillis })

    await openTracer(setup)
    await frameWhere(setup, showing("Tree · newest first"))
    await press(setup, "l")
    await frameWhere(setup, showing("· charge"))
    await press(setup, "j")
    await press(setup, "j")

    const inTree = (await framedPaneRows(setup, "Selected span"))[0]

    await openEffectTracer(setup)
    await frameWhere(setup, showing("▾ checkout"))

    const fromTree = [
      await waterfallTitle(setup),
      (await selectedSpan(setup))[0],
      await isHighlighted(setup, "· charge"),
    ]

    await press(setup, "k")
    await press(setup, "v")
    await press(setup, "v", { shift: true })
    await frameWhere(setup, showing("▾ checkout"))

    expect([inTree, fromTree, [(await selectedSpan(setup))[0], await isHighlighted(setup, "· auth")]]).toEqual([
      "charge",
      ["Waterfall · checkout · trace-1", "charge", true],
      ["auth", true],
    ])
  })

  test("a span chosen in the Waterfall keeps its trace, zoom and details cursor after the Tree selects another trace", async () => {
    const { setup } = await startApp({ width: 160, height: 40, layer: checkoutAtFourMillis })

    await openTracer(setup)
    await frameWhere(setup, showing("Tree · newest first"))
    await press(setup, "l")
    await frameWhere(setup, showing("· charge"))
    await press(setup, "j")
    await press(setup, "j")
    await openEffectTracer(setup)
    await frameWhere(setup, showing("▾ checkout"))
    await press(setup, "k")
    await press(setup, "+")
    await press(setup, "TAB")

    await pressEach(setup, Array.replicate("j", 3))

    const chosen = [
      (await waterfall(setup))[0],
      await isHighlighted(setup, "· auth"),
      await isHighlighted(setup, "succeeded"),
    ]

    await pressEach(setup, Array.replicate("v", 3), { shift: true })

    await press(setup, "TAB", { shift: true })
    await press(setup, "j")
    await press(setup, "j")
    await frameWhere(setup, (frame) => frame.includes("Tree · newest first") && frame.includes("selected 5"))

    const inTree = (await selectedSpan(setup))[0]

    await pressEach(setup, Array.replicate("v", 3))

    await frameWhere(setup, showing("┌─ Waterfall"))
    await press(setup, "TAB")

    expect([inTree, chosen]).toEqual([
      "poll",
      ["trace 1 of 2 · 3 spans · 100µs–2.10ms of 0–4.00ms · zoomed · not following · t all traces", true, true],
    ])
    expect([
      await waterfallTitle(setup),
      (await waterfall(setup))[0],
      (await selectedSpan(setup))[0],
      await isHighlighted(setup, "· auth"),
      await isHighlighted(setup, "succeeded"),
    ]).toEqual([
      "Waterfall · checkout · trace-1",
      "trace 1 of 2 · 3 spans · 100µs–2.10ms of 0–4.00ms · zoomed · not following · t all traces",
      "auth",
      true,
      true,
    ])
  })

  test("the Waterfall keeps its selection and zoom while another section is shown", async () => {
    const { setup } = await showWaterfallOf(checkoutAtFourMillis)

    await press(setup, "j")
    await press(setup, "+")
    await press(setup, "[")
    await AppSession.letTimePass(Duration.seconds(1))
    await press(setup, "]")

    expect([(await waterfall(setup))[0], (await selectedSpan(setup))[0]]).toEqual([
      "trace 1 of 2 · 3 spans · 0–2.00ms of 0–4.00ms · zoomed · not following · t all traces",
      "checkout",
    ])
  })

  test("the selected row is highlighted, and its partial leading edge is drawn in the highlight over the bar colour", async () => {
    const { setup } = await showWaterfallOf(checkoutAtFourMillis, { width: 80, height: 24 })

    await press(setup, "t")
    await press(setup, "k")

    const maybeEdge = Option.flatMap(await spansOnLineWith(setup, "poll"), (spans) =>
      Array.findFirst(spans, (textSpan) => textSpan.text === "▎"),
    )

    expect(Option.map(maybeEdge, (textSpan) => [textSpan.fg.toInts(), textSpan.bg.toInts()])).toEqual(
      Option.some([selectedBackground, succeededBar]),
    )
    expect(await isHighlighted(setup, "poll")).toBe(true)
  })

  test("at 80 x 24 the selected span sits under the rows as a summary, and tab with j and k walks every line of it", async () => {
    const { setup } = await showWaterfallOf(withLongTraceId, { width: 80, height: 24 })

    await press(setup, "j")
    await press(setup, "l")
    await press(setup, "j")
    await press(setup, "j")

    const selectedSummary = spaced(await selectedSpan(setup))

    await press(setup, "TAB")

    await pressEach(setup, Array.replicate("j", 18))

    const identity = spaced(await selectedSpan(setup))

    await pressEach(setup, Array.replicate("k", 30))

    expect([await waterfallTitle(setup), selectedSummary, identity, spaced(await selectedSpan(setup))[0]]).toEqual([
      "Waterfall · checkout · trace-1",
      [
        "charge",
        "FAILED · 1.50ms · Error",
        "the only ended charge · p50 = max 1.50ms (n < 2)",
        "location not sent · trace 4bf92f3577b34da6a3ce929d0e0e4736 · span charge",
        "1 attribute · 0 events · tab details",
        "",
      ],
      [
        "",
        "Identity",
        "location  not sent",
        "trace  4bf92f3577b34da6a3ce929d0e0e4736",
        "span  charge",
        "parent  checkout",
      ],
      "charge",
    ])
  })

  test("y copies the selected span's ID and o hands the place its trace attribute names to the editor", async () => {
    const { setup } = await startApp({
      layer: withSpans([
        TracerFixtures.span({
          spanId: "located",
          name: "located",
          status: TracerFixtures.succeededBetween("1000", "3501000"),
          attributes: `[["@effect/devtools/trace","located (/app/src/db.ts:12:5)"]]`,
        }),
        TracerFixtures.span({
          spanId: "newer",
          name: "newer",
          status: TracerFixtures.succeededBetween("4000000", "5000000"),
        }),
      ]),
    })

    await openEffectTracer(setup)
    await frameWhere(setup, showing("· newer"))
    await press(setup, "t")
    await frameWhere(setup, showing("· located"))
    await press(setup, "k")
    await press(setup, "y")

    const copied = await noticeRow(setup)

    await press(setup, "o")

    expect([copied, await noticeRow(setup)]).toEqual([
      " Copied the span ID of located: located",
      " No editor: set $VISUAL or $EDITOR before starting efftui",
    ])
  })

  test("an attribute key holding a terminal escape and a line break shows them as spaces in the selected span", async () => {
    const { setup } = await startApp({
      layer: withSpans([
        TracerFixtures.span({
          spanId: "probe",
          name: "probe",
          status: TracerFixtures.succeededBetween(afterCheckoutStart(0), afterCheckoutStart(500)),
          attributes: `[["evil\\u001b[41mRED\\nkey","plain"]]`,
        }),
      ]).pipe(Layer.provideMerge(wallClockAt(checkoutStart + 4_000_000n))),
    })

    await openEffectTracer(setup)
    await frameWhere(setup, showing("· probe"))
    await press(setup, "j")
    await press(setup, "TAB")

    await pressEach(setup, Array.replicate("j", 30))

    expect(Array.filter(spaced(await selectedSpan(setup)), (row) => row.includes("plain"))).toEqual([
      "evil [41mRED…  plain",
    ])
  })

  test("spans from a connected app show up in the Waterfall against the live clock", async () => {
    const { setup, scope } = await startApp()
    const port = await startServerFromPane(setup)

    await connectApp(scope, { port, name: "demo-app" })
    await showEffectTracer(setup)
    await frameWhere(setup, showing("demo.request"))

    expect(await titleRow(setup)).toContain("┌─ Waterfall · ")
  })
})
