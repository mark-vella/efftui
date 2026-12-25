import { describe, expect, setDefaultTimeout, test } from "bun:test"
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
import { ClientId, ClientName, ServerStatus } from "@efftui/devtools/domain.ts"
import { Terminal, terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { ClipboardUnavailable } from "@efftui/terminal/error.ts"
import { appConfigTestLayer, appLayerOn, appLayerWith } from "@efftui/testing/app-layer.ts"
import {
  colorsOf,
  frameShowing,
  noticeRow,
  press,
  pressEach,
  pressInOneRead,
  pressLeader,
  startSession,
  statusRow,
} from "@efftui/testing/app-session.ts"
import { onDisk, readOnceWritten, temporaryDirectory } from "@efftui/testing/disk.ts"
import { counter, polledMetrics } from "@efftui/testing/metrics-app.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import type { Telemetry } from "@efftui/tracer/SpanTree.ts"
import { reported, someParent, span, spanJson, succeededBetween } from "@efftui/tracer/fixtures.ts"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const roomForAnyPath = 400

const decodeExportedSpans = Schema.decodeResult(
  Schema.fromJsonString(Schema.Struct({ spans: Schema.Array(Schema.Json) })),
)

const requestJson = spanJson({ spanId: "request", name: "request" })

const traces = [
  span({ spanId: "query", name: "db.query", parent: someParent(requestJson) }),
  span({
    spanId: "request",
    name: "request",
    status: succeededBetween("1000", "3501000"),
    attributes: `[["http.route","/orders"],["@effect/devtools/trace","handler (/srv/app/src/orders.ts:42:7)"]]`,
  }),
]

const withSpans = (messages: ReadonlyArray<Telemetry>, layer: AppLayer = appLayerOn(0)): AppLayer =>
  Layer.effectDiscard(
    SpanStore.use((store) =>
      Effect.forEach(messages, (message) => store.ingest(reported(message)), { concurrency: 1, discard: true }),
    ),
  ).pipe(Layer.provideMerge(layer))

const copyingInto = (copies: Ref.Ref<ReadonlyArray<string>>): AppLayer => appLayerOn(0, terminalRecordingLayer(copies))

const withOneClient = (layer: AppLayer): AppLayer =>
  Layer.effect(
    DevToolsClients,
    Effect.gen(function* () {
      const clients = yield* DevToolsClients
      const connectedAt = yield* DateTime.now
      const app = { id: ClientId.make(1), name: ClientName.make("orders-api"), connectedAt }

      return DevToolsClients.of({
        ...clients,
        status: Stream.make(ServerStatus.Listening({ port: 34_437 })).pipe(Stream.concat(Stream.never)),
        clients: Stream.make({ clients: [app], active: Option.some(app.id) }).pipe(Stream.concat(Stream.never)),
      })
    }),
  ).pipe(Layer.provideMerge(layer))

const withRequestCount = (layer: AppLayer): AppLayer =>
  polledMetrics([[counter("http.requests", 1234)]], { client: ClientId.make(1), every: Duration.millis(500) }).pipe(
    Layer.provideMerge(layer),
  )

const recordingEditor = `#!/bin/sh
printf '%s\\n' "$@" > "$(dirname "$0")/args"
`

const editorIn = (directory: string) =>
  onDisk(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const script = path.join(directory, "editor.sh")

      yield* fs.writeFileString(script, recordingEditor)
      yield* fs.chmod(script, 0o755)

      return script
    }),
  )

const openTracer = async (setup: Awaited<ReturnType<typeof startSession>>) => {
  await press(setup, "]")
  await frameShowing(setup, "3.50ms")
}

describe("copy, reveal and export from the app", () => {
  test("ctrl+x lists the theme picker and the session export beside the Sections and Server menus", async () => {
    const setup = await startSession(appLayerOn(0))

    await pressLeader(setup)

    const frame = setup.captureCharFrame()

    expect(frame).toContain("│ p  +Sections ")
    expect(frame).toContain("│ s  +Server ")
    expect(frame).toContain("│ t  Choose a theme ")
    expect(frame).toContain("│ e  Export the spans and metrics to a JSON file ")
  })

  test("y on an attribute line of the focused Selected span copies its value, and the notice line says what it copied", async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const setup = await startSession(withSpans(traces, copyingInto(copies)))

    await openTracer(setup)
    await press(setup, "TAB")

    await pressEach(setup, Array.replicate("j", 17))

    await press(setup, "y")

    expect(Ref.getUnsafe(copies)).toEqual(["/orders"])
    expect(noticeRow(setup)).toBe(" Copied http.route: /orders")
    expect(colorsOf(setup, "Copied http.route")?.fg).toEqual([158, 206, 106, 255])
  })

  test("j and y in one read copy the span j moved to, not the span before it", async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const setup = await startSession(withSpans(traces, copyingInto(copies)))

    await openTracer(setup)
    await press(setup, "l")
    await pressInOneRead(setup, "jy")
    await frameShowing(setup, "Copied")

    expect({ copies: Ref.getUnsafe(copies), notice: noticeRow(setup) }).toEqual({
      copies: ["query"],
      notice: " Copied the span ID of db.query: query",
    })
  })

  test("tab, j and y in one read copy the details line j moved to", async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const setup = await startSession(withSpans(traces, copyingInto(copies)))

    await openTracer(setup)
    await pressInOneRead(setup, `\t${"j".repeat(14)}y`)
    await frameShowing(setup, "Copied")

    expect({ copies: Ref.getUnsafe(copies), notice: noticeRow(setup) }).toEqual({
      copies: ["request"],
      notice: " Copied the span ID of request: request",
    })
  })

  test("y with the Clients details focused copies the selected client's name", async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const setup = await copies.pipe(copyingInto, withOneClient, startSession())

    await press(setup, "TAB")
    await frameShowing(setup, "orders-api · #1 · active")
    await press(setup, "y")

    expect(Ref.getUnsafe(copies)).toEqual(["orders-api"])
    expect(noticeRow(setup)).toBe(" Copied the client name: orders-api")
  })

  test("y on the Metrics pane copies the selected metric's value", async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const setup = await copies.pipe(copyingInto, withRequestCount, startSession())

    await press(setup, "]")
    await press(setup, "]")
    await frameShowing(setup, "http.requests")
    await press(setup, "y")

    expect(Ref.getUnsafe(copies)).toEqual(["1,234"])
    expect(noticeRow(setup)).toBe(" Copied http.requests: 1,234")
  })

  test("y in the Metrics' Charts view copies the charted metric's value", async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const setup = await copies.pipe(copyingInto, withRequestCount, startSession())

    await press(setup, "]")
    await press(setup, "]")
    await press(setup, "v")
    await frameShowing(setup, "http.requests · Counter")
    await press(setup, "y")

    expect(Ref.getUnsafe(copies)).toEqual(["1,234"])
  })

  test("o on the Metrics pane opens nothing and says metrics have no source location", async () => {
    const setup = await startSession(withRequestCount(appLayerOn(0)))

    await press(setup, "]")
    await press(setup, "]")
    await frameShowing(setup, "http.requests")
    await press(setup, "o")

    expect(noticeRow(setup)).toBe(" Metrics have no source location")
  })

  test("y in an empty Tracer copies nothing and says so", async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const setup = await startSession(copyingInto(copies))

    await press(setup, "]")
    await frameShowing(setup, "No spans yet.")
    await press(setup, "y")

    expect(Ref.getUnsafe(copies)).toEqual([])
    expect(noticeRow(setup)).toBe(" Nothing to copy here")
    expect(colorsOf(setup, "Nothing to copy here")?.fg).toEqual([247, 118, 142, 255])
  })

  test("o on a span with a source location starts the config file's editor command with that location", async () => {
    const { path: directory, scope } = await temporaryDirectory()
    const editor = await editorIn(directory)
    const configured = appLayerWith(appConfigTestLayer({ editor: `${editor} --goto {file}:{line}:{column}` }))
    const setup = await startSession(withSpans(traces, configured), { scope, width: roomForAnyPath })

    await openTracer(setup)
    await press(setup, "o")

    expect(await readOnceWritten(`${directory}/args`)).toBe("--goto\n/srv/app/src/orders.ts:42:7\n")
    expect(noticeRow(setup)).toBe(` Opened /srv/app/src/orders.ts:42:7 in ${editor}`)
  })

  for (const width of [80, 140, 160]) {
    test(`o with no editor gives startup guidance at ${width} columns`, async () => {
      const setup = await startSession(withSpans(traces), { width })

      await openTracer(setup)
      await press(setup, "o")

      expect(noticeRow(setup)).toBe(" No editor: set $VISUAL or $EDITOR before starting efftui")
    })

    test(`y with a clipboard send failure gives recovery at ${width} columns`, async () => {
      const terminal = Layer.mock(Terminal)({ copy: () => Effect.fail(ClipboardUnavailable.make({})) })
      const setup = await appLayerOn(0, terminal).pipe(withOneClient, startSession({ width }))

      await press(setup, "TAB")
      await frameShowing(setup, "orders-api · #1 · active")
      await press(setup, "y")

      expect(noticeRow(setup)).toBe(" Could not copy the client name; try again or use an OSC 52 terminal")
    })
  }

  test("an unsuccessful editor command shows its reason and a command check", async () => {
    const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ EDITOR: "false" }))
    const layer = environment.pipe(Layer.provideMerge(withSpans(traces)))
    const setup = await startSession(layer, { width: 140 })

    await openTracer(setup)
    await press(setup, "o")
    await frameShowing(setup, "Editor failed:")

    expect(noticeRow(setup)).toBe(
      " Editor failed: exited with code 1; check outside efftui: false /srv/app/src/orders.ts",
    )
  })

  test("ctrl+x e writes the session under the state directory and the notice names the file", async () => {
    const { path: stateHome, scope } = await temporaryDirectory()
    const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ XDG_STATE_HOME: stateHome }))
    const layer = environment.pipe(Layer.provideMerge(withSpans(traces)))
    const setup = await startSession(layer, { scope, width: roomForAnyPath })

    await pressLeader(setup)
    await press(setup, "e")
    await frameShowing(setup, "Exported")

    const [, file = ""] = /^ Exported 2 spans and 0 metrics to (\S+)$/.exec(noticeRow(setup) ?? "") ?? []

    expect(file).toStartWith(`${stateHome}/efftui/exports/`)
    expect(Result.getOrThrow(decodeExportedSpans(await readOnceWritten(file))).spans).toHaveLength(2)
  })

  test("at 80x24 a notice longer than the line is cut short, and the status line keeps quit, help and the leader", async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const longValue = "x".repeat(200)

    const setup = await startSession(
      withSpans(
        [span({ spanId: "long", name: "long", attributes: `[["query","${longValue}"]]` })],
        copyingInto(copies),
      ),
      { width: 80 },
    )

    await press(setup, "]")
    await frameShowing(setup, "long")
    await press(setup, "TAB")

    await pressEach(setup, Array.replicate("j", 12))

    await press(setup, "y")

    expect(Ref.getUnsafe(copies)).toEqual([longValue])
    expect(noticeRow(setup)).toBe(` Copied query: ${"x".repeat(24)}...${"x".repeat(38)}`)
    expect(statusRow(setup)).toBe(" q quit  ? help  ctrl+x menu  v view  j/k scroll  y copy  o location")
  })
})
