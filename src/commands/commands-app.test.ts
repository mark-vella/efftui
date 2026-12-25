import { expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

import type { AppLayer } from "@efftui/app/runtime.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import * as DevToolsDomain from "@efftui/devtools/domain.ts"
import { Terminal, terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { ClipboardUnavailable } from "@efftui/terminal/error.ts"
import * as AppLayers from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import * as Disk from "@efftui/testing/disk.ts"
import { counter, polledMetrics } from "@efftui/testing/metrics-app.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import type { Telemetry } from "@efftui/tracer/SpanTree.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const roomForAnyPath = 400

const decodeExportedSpans = Schema.decodeResult(
  Schema.fromJsonString(Schema.Struct({ spans: Schema.Array(Schema.Json) })),
)

const requestJson = TracerFixtures.spanJson({ spanId: "request", name: "request" })

const traces = [
  TracerFixtures.span({ spanId: "query", name: "db.query", parent: TracerFixtures.someParent(requestJson) }),
  TracerFixtures.span({
    spanId: "request",
    name: "request",
    status: TracerFixtures.succeededBetween("1000", "3501000"),
    attributes: `[["http.route","/orders"],["@effect/devtools/trace","handler (/srv/app/src/orders.ts:42:7)"]]`,
  }),
]

const withSpans = (messages: ReadonlyArray<Telemetry>, layer: AppLayer = AppLayers.appLayerOn(0)): AppLayer =>
  Layer.effectDiscard(
    SpanStore.use((store) =>
      Effect.forEach(messages, (message) => store.ingest(TracerFixtures.reported(message)), {
        concurrency: 1,
        discard: true,
      }),
    ),
  ).pipe(Layer.provideMerge(layer))

const copyingInto = (copies: Ref.Ref<ReadonlyArray<string>>): AppLayer =>
  AppLayers.appLayerOn(0, terminalRecordingLayer(copies))

const withOneClient = (layer: AppLayer): AppLayer =>
  Layer.effect(
    DevToolsClients,
    Effect.gen(function* () {
      const clients = yield* DevToolsClients
      const connectedAt = yield* DateTime.now

      const app = {
        id: DevToolsDomain.ClientId.make(1),
        name: DevToolsDomain.ClientName.make("orders-api"),
        connectedAt,
      }

      return DevToolsClients.of({
        ...clients,
        status: Stream.make(DevToolsDomain.ServerStatus.Listening({ port: 34_437 })).pipe(Stream.concat(Stream.never)),
        clients: Stream.make({ clients: [app], active: Option.some(app.id) }).pipe(Stream.concat(Stream.never)),
      })
    }),
  ).pipe(Layer.provideMerge(layer))

const withRequestCount = (layer: AppLayer): AppLayer =>
  polledMetrics([[counter("http.requests", 1234)]], {
    client: DevToolsDomain.ClientId.make(1),
    every: Duration.millis(500),
  }).pipe(Layer.provideMerge(layer))

const recordingEditor = `#!/bin/sh
printf '%s\\n' "$@" > "$(dirname "$0")/args"
`

const editorIn = (directory: string) =>
  Disk.onDisk(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const script = path.join(directory, "editor.sh")

      yield* fs.writeFileString(script, recordingEditor)
      yield* fs.chmod(script, 0o755)

      return script
    }),
  )

const openTracer = async (setup: Awaited<ReturnType<typeof AppSession.startSession>>) => {
  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "3.50ms")
}

test("ctrl+x lists the theme picker and the session export beside the Sections and Server menus", async () => {
  const setup = await AppSession.startSession(AppLayers.appLayerOn(0))

  await AppSession.pressLeader(setup)

  const frame = setup.captureCharFrame()

  expect(frame).toContain("│ p  +Sections ")
  expect(frame).toContain("│ s  +Server ")
  expect(frame).toContain("│ t  Choose a theme ")
  expect(frame).toContain("│ e  Export the spans and metrics to a JSON file ")
})

test("y on an attribute line of the focused Selected span copies its value, and the notice line says what it copied", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await AppSession.startSession(withSpans(traces, copyingInto(copies)))

  await openTracer(setup)
  await AppSession.press(setup, "TAB")

  await AppSession.pressEach(setup, Array.replicate("j", 17))

  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied http.route")

  expect(Ref.getUnsafe(copies)).toEqual(["/orders"])
  expect(AppSession.noticeRow(setup)).toBe(" Copied http.route: /orders")
  expect(AppSession.colorsOf(setup, "Copied http.route")?.fg).toEqual([158, 206, 106, 255])
})

test("j and y in one read copy the span j moved to, not the span before it", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await AppSession.startSession(withSpans(traces, copyingInto(copies)))

  await openTracer(setup)
  await AppSession.press(setup, "l")
  await AppSession.pressInOneRead(setup, "jy")
  await AppSession.frameShowing(setup, "Copied")

  expect({ copies: Ref.getUnsafe(copies), notice: AppSession.noticeRow(setup) }).toEqual({
    copies: ["query"],
    notice: " Copied the span ID of db.query: query",
  })
})

test("tab, j and y in one read copy the details line j moved to", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await AppSession.startSession(withSpans(traces, copyingInto(copies)))

  await openTracer(setup)
  await AppSession.pressInOneRead(setup, `\t${"j".repeat(14)}y`)
  await AppSession.frameShowing(setup, "Copied")

  expect({ copies: Ref.getUnsafe(copies), notice: AppSession.noticeRow(setup) }).toEqual({
    copies: ["request"],
    notice: " Copied the span ID of request: request",
  })
})

test("y with the Clients details focused copies the selected client's name", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await copies.pipe(copyingInto, withOneClient, AppSession.startSession())

  await AppSession.press(setup, "TAB")
  await AppSession.frameShowing(setup, "orders-api · #1 · active")
  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied the client name")

  expect(Ref.getUnsafe(copies)).toEqual(["orders-api"])
  expect(AppSession.noticeRow(setup)).toBe(" Copied the client name: orders-api")
})

test("y on the Metrics pane copies the selected metric's value", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await copies.pipe(copyingInto, withRequestCount, AppSession.startSession())

  await AppSession.press(setup, "]")
  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "http.requests")
  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied http.requests")

  expect(Ref.getUnsafe(copies)).toEqual(["1,234"])
  expect(AppSession.noticeRow(setup)).toBe(" Copied http.requests: 1,234")
})

test("y in the Metrics' Charts view copies the charted metric's value", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await copies.pipe(copyingInto, withRequestCount, AppSession.startSession())

  await AppSession.press(setup, "]")
  await AppSession.press(setup, "]")
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, "http.requests · Counter")
  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied")

  expect(Ref.getUnsafe(copies)).toEqual(["1,234"])
})

test("o on the Metrics pane opens nothing and says metrics have no source location", async () => {
  const setup = await AppSession.startSession(withRequestCount(AppLayers.appLayerOn(0)))

  await AppSession.press(setup, "]")
  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "http.requests")
  await AppSession.press(setup, "o")
  await AppSession.frameShowing(setup, "Metrics have no source")

  expect(AppSession.noticeRow(setup)).toBe(" Metrics have no source location")
})

test("y in an empty Tracer copies nothing and says so", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await AppSession.startSession(copyingInto(copies))

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "No spans yet.")
  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Nothing to copy here")

  expect(Ref.getUnsafe(copies)).toEqual([])
  expect(AppSession.noticeRow(setup)).toBe(" Nothing to copy here")
  expect(AppSession.colorsOf(setup, "Nothing to copy here")?.fg).toEqual([247, 118, 142, 255])
})

test("o on a span with a source location starts the config file's editor command with that location", async () => {
  const { path: directory, scope } = await Disk.temporaryDirectory()
  const editor = await editorIn(directory)

  const configured = AppLayers.appLayerWith(
    AppLayers.appConfigTestLayer({ editor: `${editor} --goto {file}:{line}:{column}` }),
  )

  const setup = await AppSession.startSession(withSpans(traces, configured), { scope, width: roomForAnyPath })

  await openTracer(setup)
  await AppSession.press(setup, "o")
  await AppSession.frameShowing(setup, "Opened /srv/app")

  expect(await Disk.readOnceWritten(`${directory}/args`)).toBe("--goto\n/srv/app/src/orders.ts:42:7\n")
  expect(AppSession.noticeRow(setup)).toBe(` Opened /srv/app/src/orders.ts:42:7 in ${editor}`)
})

for (const width of [80, 140, 160]) {
  test(`o with no editor gives startup guidance at ${width} columns`, async () => {
    const setup = await AppSession.startSession(withSpans(traces), { width })

    await openTracer(setup)
    await AppSession.press(setup, "o")
    await AppSession.frameShowing(setup, "No editor:")

    expect(AppSession.noticeRow(setup)).toBe(" No editor: set $VISUAL or $EDITOR before starting efftui")
  })

  test(`y with a clipboard send failure gives recovery at ${width} columns`, async () => {
    const terminal = Layer.mock(Terminal)({ copy: () => Effect.fail(ClipboardUnavailable.make({})) })
    const setup = await AppLayers.appLayerOn(0, terminal).pipe(withOneClient, AppSession.startSession({ width }))

    await AppSession.press(setup, "TAB")
    await AppSession.frameShowing(setup, "orders-api · #1 · active")
    await AppSession.press(setup, "y")
    await AppSession.frameShowing(setup, "Could not copy")

    expect(AppSession.noticeRow(setup)).toBe(" Could not copy the client name; try again or use an OSC 52 terminal")
  })
}

test("an unsuccessful editor command shows its reason and a command check", async () => {
  const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ EDITOR: "false" }))
  const layer = environment.pipe(Layer.provideMerge(withSpans(traces)))
  const setup = await AppSession.startSession(layer, { width: 140 })

  await openTracer(setup)
  await AppSession.press(setup, "o")
  await AppSession.frameShowing(setup, "Editor failed:")

  expect(AppSession.noticeRow(setup)).toBe(
    " Editor failed: exited with code 1; check outside efftui: false /srv/app/src/orders.ts",
  )
})

test("ctrl+x e writes the session under the state directory and the notice names the file", async () => {
  const { path: stateHome, scope } = await Disk.temporaryDirectory()
  const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ XDG_STATE_HOME: stateHome }))
  const layer = environment.pipe(Layer.provideMerge(withSpans(traces)))
  const setup = await AppSession.startSession(layer, { scope, width: roomForAnyPath })

  await AppSession.pressLeader(setup)
  await AppSession.press(setup, "e")
  await AppSession.frameShowing(setup, "Exported")

  const [, file = ""] = /^ Exported 2 spans and 0 metrics to (\S+)$/.exec(AppSession.noticeRow(setup) ?? "") ?? []

  expect(file).toStartWith(`${stateHome}/efftui/exports/`)
  expect(Result.getOrThrow(decodeExportedSpans(await Disk.readOnceWritten(file))).spans).toHaveLength(2)
})

test("at 80x24 a notice longer than the line is cut short, and the status line keeps quit, help and the leader", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const longValue = "x".repeat(200)

  const setup = await AppSession.startSession(
    withSpans(
      [TracerFixtures.span({ spanId: "long", name: "long", attributes: `[["query","${longValue}"]]` })],
      copyingInto(copies),
    ),
    { width: 80 },
  )

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "long")
  await AppSession.press(setup, "TAB")

  await AppSession.pressEach(setup, Array.replicate("j", 12))

  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied query")

  expect(Ref.getUnsafe(copies)).toEqual([longValue])
  expect(AppSession.noticeRow(setup)).toBe(` Copied query: ${"x".repeat(24)}...${"x".repeat(38)}`)
  expect(AppSession.statusRow(setup)).toBe(" q quit  ? help  ctrl+x menu  v view  j/k scroll  y copy  o location")
})
