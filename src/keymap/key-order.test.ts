import { expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"

import type { AppLayer } from "@efftui/app/runtime.ts"
import { Editor } from "@efftui/editor/Editor.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import * as AppLayers from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import * as DebugSessions from "@efftui/testing/debug-session.ts"
import { populatedApp } from "@efftui/testing/populated-app.ts"
import { builtInThemes } from "@efftui/theme/catalog.ts"
import type { BuiltInThemeId } from "@efftui/theme/catalog.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"
import { rgbToHex } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const ctrlX = "\u0018"

const located = TracerFixtures.span({
  spanId: "request",
  name: "request",
  attributes: `[["@effect/devtools/trace","handler (/srv/app/src/orders.ts:42:7)"]]`,
})

const twoRoots = [
  TracerFixtures.span({ spanId: "poll", name: "poll", status: TracerFixtures.succeededBetween("0", "1000000") }),
  TracerFixtures.span({ spanId: "request", name: "request", status: TracerFixtures.succeededBetween("0", "3000000") }),
]

const tracerWithOneSpan = (copies: Ref.Ref<ReadonlyArray<string>>): AppLayer =>
  Layer.effectDiscard(SpanStore.use((store) => store.ingest(TracerFixtures.reported(located)))).pipe(
    Layer.provideMerge(AppLayers.appLayerOn(0, terminalRecordingLayer(copies))),
  )

const tracerWithTwoRoots = (copies: Ref.Ref<ReadonlyArray<string>>): AppLayer =>
  Layer.effectDiscard(
    SpanStore.use((store) =>
      Effect.forEach(twoRoots, (message) => store.ingest(TracerFixtures.reported(message)), {
        concurrency: 1,
        discard: true,
      }),
    ),
  ).pipe(Layer.provideMerge(AppLayers.appLayerOn(0, terminalRecordingLayer(copies))))

const startOnClientsPane = async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await copies.pipe(tracerWithOneSpan, AppSession.startSession())

  return { setup, copies }
}

test("tab and j in one read scroll the Clients details that tab focused", async () => {
  const setup = await AppSession.startSession(populatedApp("checkout"))

  await AppSession.frameShowing(setup, "checkout · #1 · active")
  await AppSession.pressInOneRead(setup, "\tj")
  await AppSession.frameShowing(setup, "j/k scroll")

  expect([setup.captureCharFrame().includes("checkout · #1 · active"), AppSession.statusRow(setup)]).toEqual([
    false,
    " q quit  ? help  ctrl+x menu  j/k scroll  y copy  o location  tab/shift+tab pane  [/] section",
  ])
})

test("] and y in one read copy from the Tracer that ] shows, not from the Clients pane", async () => {
  const { setup, copies } = await startOnClientsPane()

  await AppSession.pressInOneRead(setup, "]y")
  await AppSession.frameShowing(setup, "Copied")

  expect({ copies: Ref.getUnsafe(copies), notice: AppSession.noticeRow(setup) }).toEqual({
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

  const setup = await copies.pipe(tracerWithOneSpan, Layer.merge(editor), AppSession.startSession())

  await AppSession.pressInOneRead(setup, "]o")
  await AppSession.frameShowing(setup, "Opened")

  expect(Ref.getUnsafe(opened)).toEqual([{ path: "/srv/app/src/orders.ts", line: 42, column: 7 }])
  expect(AppSession.noticeRow(setup)).toBe(" Opened /srv/app/src/orders.ts:42:7 in code")
})

test("ctrl+x p t and y in one read copy from the Tracer the leader jumped to", async () => {
  const { setup, copies } = await startOnClientsPane()

  await AppSession.pressInOneRead(setup, `${ctrlX}pty`)
  await AppSession.frameShowing(setup, "Copied")

  expect(Ref.getUnsafe(copies)).toEqual(["request"])
})

test("? and j in one read open the help, and the j scrolls the help instead of the Clients pane", async () => {
  const setup = await AppSession.startSession(AppLayers.appLayerOn(0))

  await AppSession.pressInOneRead(setup, "?j")
  await AppSession.frameShowing(setup, "Help")
  await AppSession.press(setup, "ESCAPE")

  expect(setup.captureCharFrame()).toContain("┌─ Clients ─")
})

test("tab, ] and tab in one read land on the Tracer's main pane, so a later j moves the span cursor", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await copies.pipe(tracerWithTwoRoots, AppSession.startSession())

  await AppSession.pressInOneRead(setup, "\t]\t")
  await AppSession.frameShowing(setup, "Tree · newest first")
  await AppSession.press(setup, "j")
  await AppSession.press(setup, "y")

  expect(Ref.getUnsafe(copies)).toEqual(["poll"])
})

test("v and j in one read move the cursor of the Operations view v showed, not the Tracer tree's", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await copies.pipe(tracerWithTwoRoots, AppSession.startSession())

  await AppSession.press(setup, "]")
  await AppSession.pressInOneRead(setup, "vj")
  await AppSession.frameShowing(setup, "Operations · by span name")
  await AppSession.press(setup, "y")
  await AppSession.press(setup, "v", { shift: true })
  await AppSession.press(setup, "y")

  expect(Ref.getUnsafe(copies)).toEqual([
    "poll  count 1  ended 1  failed 0  err% 0%  p50 1.00ms  p95 1.00ms  p99 1.00ms  min 1.00ms  max 1.00ms  total 1.00ms  self 1.00ms  running 0",
    "request",
  ])
})

for (const { keys, jump } of [
  { keys: "jvvv", jump: "v three times" },
  { keys: `j${ctrlX}pe`, jump: "ctrl+x p e" },
]) {
  test(`j and ${jump} in one read open the Waterfall on the trace of the span j selected`, async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const setup = await copies.pipe(tracerWithTwoRoots, AppSession.startSession())

    await AppSession.press(setup, "]")
    await AppSession.frameShowing(setup, "2 spans")
    await AppSession.pressInOneRead(setup, keys)

    expect(await AppSession.frameShowing(setup, "Waterfall · poll")).toContain("trace 2 of 2")
  })
}

test("j and v four times in one read open the Flame, and t shows the trace of the span j selected", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await copies.pipe(tracerWithTwoRoots, AppSession.startSession())

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "2 spans")
  await AppSession.pressInOneRead(setup, "jvvvv")
  await AppSession.frameShowing(setup, "Flame · all 2 traces")
  await AppSession.press(setup, "t")

  expect(await AppSession.frameShowing(setup, "Flame · trace")).toContain("Flame · trace poll")
})

test("j, v four times and t in one read open the Flame on the trace of the span j selected", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await copies.pipe(tracerWithTwoRoots, AppSession.startSession())

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "2 spans")
  await AppSession.pressInOneRead(setup, "jvvvvt")

  expect(await AppSession.frameShowing(setup, "Flame · trace")).toContain("Flame · trace poll")
})

const arrowDown = "\u001b[B"

const escape = "\u001b[27u"

const checkoutAddress = globalThis.String(DebugSessions.checkoutUrl)

const startTokyoNight = () =>
  AppSession.startSession(
    AppLayers.appLayerWith(AppLayers.appConfigTestLayer({ theme: "tokyo-night", server: { port: 0 } })),
  )

const headerBackground = (setup: TestRendererSetup) =>
  Function.pipe(
    setup.captureSpans().lines,
    Array.flatMap((line) => line.spans),
    Array.take(1),
    Array.map((span) => rgbToHex(span.bg)),
  )

const backgroundOf = (theme: BuiltInThemeId) => [builtInThemes[theme].palette.background]

test("letters typed in the read that opens the attach dialog run no command, and the dialog opens empty", async () => {
  const setup = await AppSession.startSession(AppLayers.appLayerOn(0))

  await AppSession.pressInOneRead(setup, `${ctrlX}das?]`)
  await AppSession.frameShowing(setup, "╭─ Attach Debug Session ")

  const frame = setup.captureCharFrame()

  expect(frame).toContain("│ ws://127.0.0.1:9229/… ")
  expect(frame).toContain("┌─ Clients ─")
  expect(frame).toContain("server stopped")
  expect(frame).not.toContain("╭─ Help ─")
})

test("an address and enter in one read attach to that address", async () => {
  const setup = await AppSession.startSession(DebugSessions.attachableTo(DebugSessions.checkoutSession))

  await AppSession.pressInOneRead(setup, `${ctrlX}da`)
  await AppSession.frameShowing(setup, "╭─ Attach Debug Session ")
  await AppSession.pressInOneRead(setup, `${checkoutAddress}\r`)
  await AppSession.frameShowing(setup, "debug paused")

  expect(setup.captureCharFrame()).not.toContain("╭─ Attach Debug Session ")

  await AppSession.pressInOneRead(setup, `${ctrlX}da`)

  expect(await AppSession.frameShowing(setup, "╭─ Attach Debug Session ")).toContain(`│ ${checkoutAddress} `)
})

test("an address typed and dismissed with esc in one read is gone when the dialog opens again", async () => {
  const setup = await AppSession.startSession(AppLayers.appLayerOn(0))

  await AppSession.pressInOneRead(setup, `${ctrlX}da`)
  await AppSession.frameShowing(setup, "╭─ Attach Debug Session ")
  await AppSession.pressInOneRead(setup, `ws://typo${escape}${ctrlX}da`)

  expect(await AppSession.frameShowing(setup, "╭─ Attach Debug Session ")).toContain("│ ws://127.0.0.1:9229/… ")
})

test("an address typed in the read that closes and reopens the dialog is all that the dialog holds", async () => {
  const setup = await AppSession.startSession(AppLayers.appLayerOn(0))

  await AppSession.pressInOneRead(setup, `${ctrlX}da`)
  await AppSession.frameShowing(setup, "╭─ Attach Debug Session ")
  await AppSession.pressInOneRead(setup, `ws://typo${escape}${ctrlX}daws://good`)

  expect(await AppSession.frameShowing(setup, "╭─ Attach Debug Session ")).toContain("│ ws://good ")

  await AppSession.pressInOneRead(setup, "/later")

  expect(setup.captureCharFrame()).toContain("│ ws://good/later ")
})

test("the leader, t, two moves and esc in one read leave the opening theme, and enter keeps the moved one", async () => {
  const setup = await startTokyoNight()

  await AppSession.pressInOneRead(setup, `${ctrlX}t${arrowDown}${arrowDown}${escape}`)

  expect(setup.captureCharFrame()).not.toContain("╭─ Themes ")
  expect(headerBackground(setup)).toEqual(backgroundOf("tokyo-night"))

  await AppSession.pressInOneRead(setup, `${ctrlX}t${arrowDown}\r`)

  expect(setup.captureCharFrame()).not.toContain("╭─ Themes ")
  expect(headerBackground(setup)).toEqual(backgroundOf("vantablack"))
})

test("a filter, a move and enter in one read keep the second match", async () => {
  const setup = await startTokyoNight()

  await AppSession.pressInOneRead(setup, `${ctrlX}t`)
  await AppSession.frameShowing(setup, "╭─ Themes ")
  await AppSession.pressInOneRead(setup, `dark${arrowDown}`)

  expect(setup.captureCharFrame()).toContain("│ ▸ VS Code Dark+ ")

  await AppSession.pressInOneRead(setup, "\r")

  expect(headerBackground(setup)).toEqual(backgroundOf("vscode-dark-plus"))
})

test("a filter typed in the read that closes and reopens the picker is all that the picker filters by", async () => {
  const setup = await startTokyoNight()

  await AppSession.pressInOneRead(setup, `${ctrlX}t`)
  await AppSession.frameShowing(setup, "╭─ Themes ")
  await AppSession.pressInOneRead(setup, `dark${escape}${ctrlX}tnord`)

  const frame = await AppSession.frameShowing(setup, "╭─ Themes ")

  expect(frame).toContain("│ nord ")
  expect(frame).toContain("│ ▸ Nord ")
})

test("esc and the letter after it in one read close the help and then move the pane below", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await copies.pipe(tracerWithTwoRoots, AppSession.startSession())

  await AppSession.pressInOneRead(setup, "]?")
  await AppSession.frameShowing(setup, "╭─ Help ─")
  await AppSession.pressInOneRead(setup, `j${escape}jy`)
  await AppSession.frameShowing(setup, "Copied")

  expect(Ref.getUnsafe(copies)).toEqual(["poll"])
})

test("y, v and y in one read on the Heatmap leave the Waterfall's value on the clipboard, not the Heatmap's", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await copies.pipe(tracerWithTwoRoots, AppSession.startSession())

  await AppSession.press(setup, "]")
  await AppSession.pressInOneRead(setup, "vv")
  await AppSession.frameShowing(setup, "Heatmap")
  await AppSession.pressInOneRead(setup, "yvy")
  await AppSession.frameShowing(setup, "Waterfall · ")

  const made = Ref.getUnsafe(copies)

  expect([made.length, Array.last(made)]).toEqual([2, Option.some("request")])
})

test("a stop in the read after a start stops the server, however close the two reads are", async () => {
  const setup = await AppSession.startSession(AppLayers.appLayerOn(0))

  await AppSession.pressInReads(setup, ["s", `${ctrlX}sx`])

  expect(await AppSession.frameShowing(setup, "Connection log · 2 newest first")).toContain("Server stopped")
})
