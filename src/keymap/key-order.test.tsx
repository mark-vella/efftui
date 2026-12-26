import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"

import type { AppLayer } from "@efftui/app/runtime.ts"
import { Editor } from "@efftui/editor/Editor.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { appLayerOn } from "@efftui/testing/app-layer.ts"
import { frameShowing, noticeRow, press, pressInOneRead, startSession, statusRow } from "@efftui/testing/app-session.ts"
import { populatedApp } from "@efftui/testing/populated-app.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import { reported, span, succeededBetween } from "@efftui/tracer/fixtures.ts"

setDefaultTimeout(Duration.toMillis(Duration.seconds(15)))

const ctrlX = "\u0018"

const located = span({
  spanId: "request",
  name: "request",
  attributes: `[["@effect/devtools/trace","handler (/srv/app/src/orders.ts:42:7)"]]`,
})

const twoRoots = [
  span({ spanId: "poll", name: "poll", status: succeededBetween("0", "1000000") }),
  span({ spanId: "request", name: "request", status: succeededBetween("0", "3000000") }),
]

const tracerWithOneSpan = (copies: Ref.Ref<ReadonlyArray<string>>): AppLayer =>
  Layer.effectDiscard(SpanStore.use((store) => store.ingest(reported(located)))).pipe(
    Layer.provideMerge(appLayerOn(0, terminalRecordingLayer(copies))),
  )

const startOnClientsPane = async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await startSession(tracerWithOneSpan(copies))

  return { setup, copies }
}

describe("keys that change focus, surface or mode act before the keys after them in the same read", () => {
  test("tab and j in one read scroll the Clients details that tab focused", async () => {
    const setup = await startSession(populatedApp("checkout"))

    await frameShowing(setup, "checkout · #1 · active")
    await pressInOneRead(setup, "\tj")
    await frameShowing(setup, "j/k scroll")

    expect([setup.captureCharFrame().includes("checkout · #1 · active"), statusRow(setup)]).toEqual([
      false,
      " q quit  ? help  ctrl+x menu  j/k scroll  y copy  o location  tab/shift+tab pane  [/] section",
    ])
  })

  test("] and y in one read copy from the Tracer that ] shows, not from the Clients pane", async () => {
    const { setup, copies } = await startOnClientsPane()

    await pressInOneRead(setup, "]y")
    await frameShowing(setup, "Copied")

    expect({ copies: Ref.getUnsafe(copies), notice: noticeRow(setup) }).toEqual({
      copies: ["request"],
      notice: " Copied the span ID of request: request",
    })
  })

  test("] and o in one read reveal the location of the Tracer's span", async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const opened = Ref.makeUnsafe<ReadonlyArray<SourceLocation>>([])

    const editor = Layer.mock(Editor)({
      open: (location) => Ref.update(opened, Array.append(location)).pipe(Effect.as("code")),
    })

    const setup = await startSession(Layer.merge(tracerWithOneSpan(copies), editor))

    await pressInOneRead(setup, "]o")
    await frameShowing(setup, "Opened")

    expect(Ref.getUnsafe(opened)).toEqual([{ path: "/srv/app/src/orders.ts", line: 42, column: 7 }])
    expect(noticeRow(setup)).toBe(" Opened /srv/app/src/orders.ts:42:7 in code")
  })

  test("ctrl+x p t and y in one read copy from the Tracer the leader jumped to", async () => {
    const { setup, copies } = await startOnClientsPane()

    await pressInOneRead(setup, `${ctrlX}pty`)
    await frameShowing(setup, "Copied")

    expect(Ref.getUnsafe(copies)).toEqual(["request"])
  })

  test("? and j in one read open the help, and the j scrolls the help instead of the Clients pane", async () => {
    const setup = await startSession(appLayerOn(0))

    await pressInOneRead(setup, "?j")
    await frameShowing(setup, "Help")
    await press(setup, "ESCAPE")

    expect(setup.captureCharFrame()).toContain("┌─ Clients ─")
  })

  test("tab, ] and tab in one read land on the Tracer's main pane, so a later j moves the span cursor", async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])

    const setup = await startSession(
      Layer.effectDiscard(
        SpanStore.use((store) =>
          Effect.forEach(twoRoots, (message) => store.ingest(reported(message)), { discard: true }),
        ),
      ).pipe(Layer.provideMerge(appLayerOn(0, terminalRecordingLayer(copies)))),
    )

    await pressInOneRead(setup, "\t]\t")
    await frameShowing(setup, "Tree · newest first")
    await press(setup, "j")
    await press(setup, "y")

    expect(Ref.getUnsafe(copies)).toEqual(["poll"])
  })

  test("v and j in one read move the cursor of the Operations view v showed, not the Tracer tree's", async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])

    const setup = await startSession(
      Layer.effectDiscard(
        SpanStore.use((store) =>
          Effect.forEach(twoRoots, (message) => store.ingest(reported(message)), { discard: true }),
        ),
      ).pipe(Layer.provideMerge(appLayerOn(0, terminalRecordingLayer(copies)))),
    )

    await press(setup, "]")
    await pressInOneRead(setup, "vj")
    await frameShowing(setup, "Operations · by span name")
    await press(setup, "y")
    await press(setup, "v", { shift: true })
    await press(setup, "y")

    expect(Ref.getUnsafe(copies)).toEqual([
      "poll  count 1  ended 1  failed 0  err% 0%  p50 1.00ms  p95 1.00ms  p99 1.00ms  min 1.00ms  max 1.00ms  total 1.00ms  self 1.00ms  running 0",
      "request",
    ])
  })
})
