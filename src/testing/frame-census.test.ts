import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as FileSystem from "effect/FileSystem"
import * as Option from "effect/Option"

import type { AppLayer } from "@efftui/app/runtime.ts"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import type { CapturedFrame } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

import * as AppSession from "./app-session.ts"
import * as CensusApp from "./census-app.ts"
import { onDisk } from "./disk.ts"

const cellsOf = (frame: CapturedFrame, setup: TestRendererSetup) => {
  const { visible, style, blinking, color } = setup.renderer.getCursorState()

  return Array.join(
    [
      `frame ${frame.cols}x${frame.rows}`,
      `cursor ${frame.cursor.join(",")} visible ${visible} style ${style} blinking ${blinking} color ${color.toInts().join(",")}`,
      ...Array.flatMap(frame.lines, (line, row) =>
        Array.map(
          line.spans,
          (span, index) =>
            `${row} ${Array.reduce(Array.take(line.spans, index), 0, (column, before) => column + before.width)} width ${span.width} fg ${span.fg.toInts().join(",")} bg ${span.bg.toInts().join(",")} attr ${span.attributes} ${jsonLiteral(span.text)}`,
        ),
      ),
    ],
    "\n",
  )
}

type Frame = { readonly text: string; readonly spans: string }

const frameOf = (setup: TestRendererSetup): Frame => ({
  text: setup.captureCharFrame(),
  spans: cellsOf(setup.captureSpans(), setup),
})

const sameFrame = (a: Frame, b: Frame) => a.text === b.text && a.spans === b.spans

const settlePasses = 600

const settled = async (setup: TestRendererSetup, last = frameOf(setup), quiet = 0, pass = 0): Promise<Frame> => {
  if (quiet === 2) {
    return last
  }

  expect(pass).toBeLessThan(settlePasses)

  await AppSession.nextFrame(setup)

  const next = frameOf(setup)

  return settled(setup, next, sameFrame(last, next) ? quiet + 1 : 0, pass + 1)
}

const recoloured = async (
  setup: TestRendererSetup,
  text: string,
  before: ReturnType<typeof AppSession.colorsOf>,
  pass = 0,
): Promise<void> => {
  if (!Equal.equals(AppSession.colorsOf(setup, text), before)) {
    return
  }

  expect(pass).toBeLessThan(settlePasses)

  await AppSession.nextFrame(setup)

  return recoloured(setup, text, before, pass + 1)
}

const frameShows = async (setup: TestRendererSetup, text: string) => {
  await AppSession.frameShowing(setup, text)
}

const frameWithout = async (setup: TestRendererSetup, text: string, pass = 0): Promise<void> => {
  if (!setup.captureCharFrame().includes(text)) {
    return
  }

  expect(pass).toBeLessThan(settlePasses * 2)

  await AppSession.nextFrame(setup)

  return frameWithout(setup, text, pass + 1)
}

type Act = (setup: TestRendererSetup) => Promise<void>

type Outcome = (setup: TestRendererSetup) => () => Promise<void>

type Step = {
  readonly name: string
  readonly run: Act
  readonly outcome: Outcome
  readonly expires: Option.Option<string>
}

const ready =
  (text: string): Outcome =>
  (setup) =>
  () =>
    frameShows(setup, text)

const shows =
  (text: string): Outcome =>
  (setup) => {
    expect(setup.captureCharFrame()).not.toContain(text)

    return () => frameShows(setup, text)
  }

const hides =
  (text: string): Outcome =>
  (setup) => {
    expect(setup.captureCharFrame()).toContain(text)

    return () => frameWithout(setup, text)
  }

const recolours =
  (text: string): Outcome =>
  (setup) => {
    const before = AppSession.colorsOf(setup, text)

    expect(before).toBeDefined()

    return () => recoloured(setup, text, before)
  }

const opening = (name: string, text: string): Step => ({
  name,
  run: () => Promise.resolve(),
  outcome: ready(text),
  expires: Option.none(),
})

const step = (name: string, run: Act, outcome: Outcome): Step => ({ name, run, outcome, expires: Option.none() })

const notice = (name: string, run: Act, text: string): Step => ({
  name,
  run,
  outcome: shows(text),
  expires: Option.some(text),
})

const keys =
  (...pressed: ReadonlyArray<AppSession.Key>): Act =>
  async (setup) => {
    await AppSession.pressEach(setup, pressed)
  }

const shifted =
  (key: AppSession.Key): Act =>
  (setup) =>
    AppSession.press(setup, key, { shift: true })

const ctrl =
  (key: AppSession.Key): Act =>
  (setup) =>
    AppSession.press(setup, key, { ctrl: true })

const leader =
  (...then: ReadonlyArray<AppSession.Key>): Act =>
  async (setup) => {
    await AppSession.pressLeader(setup)
    await keys(...then)(setup)
  }

const oneRead =
  (text: string): Act =>
  (setup) =>
    AppSession.pressInOneRead(setup, text)

const paste =
  (text: string): Act =>
  (setup) =>
    setup.mockInput.pasteBracketedText(text)

const populatedWalk: ReadonlyArray<Step> = [
  opening("clients", "checkout · #1 · active"),
  step("clients-next", keys("j"), shows("worker · #2")),
  step("clients-details", keys("TAB"), shows("j/k scroll")),
  step("clients-details-down", keys("j"), hides("worker · #2")),
  step("clients-list", shifted("TAB"), shows("enter activate")),
  step("help", keys("?"), shows("╭─ Help ─")),
  step("help-down", keys("j", "j", "j"), hides("General")),
  step("help-bottom", keys("END"), shows("Page up")),
  step("help-closed", keys("ESCAPE"), shows("ctrl+x menu")),
  step("which-key", leader(), shows("╭─ ctrl+x ─")),
  step("which-key-sections", keys("p"), shows("╭─ ctrl+x p ─")),
  step("which-key-closed", keys("ESCAPE"), shows("ctrl+x menu")),
  step("theme-picker", leader("t"), shows("╭─ Themes ─")),
  step("theme-picker-down", keys("ARROW_DOWN"), shows("▸ Vantablack")),
  step("theme-picker-cancelled", keys("ESCAPE"), shows("ctrl+x menu")),
  step("tracer", keys("]"), shows("· Report.export")),
  step("tracer-next", keys("j"), shows("FAILED · 206.00ms · PaymentDeclined")),
  step("tracer-expand", keys("l"), shows("▾ Checkout.submit")),
  step("tracer-child", keys("j"), shows("FAILED · 106.00ms · PaymentDeclined")),
  step("tracer-parent", keys("h"), shows("FAILED · 206.00ms · PaymentDeclined")),
  step("tracer-details", keys("TAB"), shows("j/k scroll")),
  step("tracer-details-down", keys("j"), recolours("FAILED · 206.00ms · PaymentDeclined")),
  step("tracer-tree", shifted("TAB"), shows("h collapse")),
  step("operations", keys("v"), shows("Operations · by span name")),
  step("operations-sort", keys("s"), shows("by self ▼")),
  step("operations-reverse", shifted("s"), shows("by self ▲")),
  step("operations-next", keys("j"), shows("selected 2")),
  step("heatmap", keys("v"), shows("Selected cell")),
  step("heatmap-earlier", keys("h"), hides("Checkout.submit 1")),
  step("heatmap-name", keys("n"), shows("only Cart.load")),
  step("waterfall", leader("p", "e"), shows("Waterfall · Checkout.submit")),
  step("waterfall-expand", keys("l"), shows("▾ Checkout.submit")),
  step("waterfall-next", keys("j"), shows("OK · 19.00ms")),
  step("waterfall-zoom", keys("+"), shows("500µs–104ms of 0–206ms")),
  step("waterfall-scope", keys("t"), shows("Waterfall · all traces")),
  step("flame", keys("v"), shows("▌all traces · 3.72s+")),
  step("flame-child", keys("j"), shows("total 2.50s+")),
  step("flame-zoom", keys("RETURN"), shows("Flame · all 7 traces · zoomed")),
  step("flame-reset", keys("0"), shows("▌Checkout.submit · 1.22s")),
  step("flame-scope", keys("t"), shows("▌Payment.authorize · 106ms")),
  step("tracer-tree-again", keys("v"), shows("Tree · newest first")),
  step("metrics", keys("]"), shows("▸ S db.query")),
  step("one-read-jj", oneRead("jj"), shows("Histogram · unit ms · 17.86 ms (mean)")),
  step("one-read-lj", oneRead("lj"), shows("▾ H http.latency")),
  notice("one-read-jy", oneRead("jy"), "Copied Sum of http.latency: 125 ms"),
  step("one-read-j-tab-j", oneRead("j\tj"), shows("j/k scroll")),
  step("metrics-tree-list", shifted("TAB"), shows("h collapse")),
  notice("one-read-vy", oneRead("vy"), "Copied Min of http.latency: 4 ms"),
  step("metrics-tree", shifted("v"), shows("Metrics · Tree")),
  step("metrics-deep-down", keys(...Array.replicate("j", 30)), shows("queue.21.depth")),
  step("metrics-back-up", keys(...Array.replicate("k", 10)), shows("Counter · 132")),
  step("charts", keys("v"), shows("Distribution")),
  step("charts-next", keys("j"), shows("Counter · 144")),
  step("charts-details", keys("TAB"), shows("j/k scroll")),
  step("charts-list", shifted("TAB"), shows("j/k select")),
  step("metrics-tree-again", shifted("v"), shows("Metrics · Tree")),
  step("context-detached", keys("]"), shows("No debug session")),
  step("stack-detached", keys("]"), shows("Span Stack")),
  step("fibers-detached", keys("]"), shows("Selected fiber")),
  step("breakpoints-detached", keys("]"), shows("Selected value")),
  step("attach-dialog", leader("d", "a"), shows("Attach Debug Session")),
  step("attach-url", paste("ws://127.0.0.1:9229/debuggee"), shows("ws://127.0.0.1:9229/debuggee")),
  step("breakpoints-paused", keys("RETURN"), shows("▸ Fiber Defect")),
  step("breakpoints-details", keys("TAB"), shows("j/k scroll")),
  step("breakpoints-list", shifted("TAB"), shows("j/k select")),
  step("fibers-paused", keys("["), shows("Products.fetch")),
  step("fibers-next", keys("j"), shows("selected 3")),
  step("fibers-expand", keys("RETURN"), shows("First Seen")),
  step("fibers-details", keys("TAB"), shows("j/k scroll")),
  step("fibers-tree", shifted("TAB"), shows("x interrupt")),
  step("stack-paused", keys("["), shows("external span")),
  step("stack-ignore-list", keys("i"), shows("Ignore list off: Payment.*")),
  step("stack-next", keys("j"), shows("selected 2")),
  step("stack-details", keys("TAB"), shows("j/k scroll")),
  step("stack-list", shifted("TAB"), shows("i ignore list")),
  step("context-paused", keys("["), shows("▸ app/PaymentGateway")),
  step("context-expand", keys("RETURN"), shows("▾ app/PaymentGateway")),
  step("context-details", keys("TAB"), shows("j/k scroll")),
  step("context-details-down", keys("j"), recolours("A service in the paused")),
  step("context-tree", shifted("TAB"), shows("enter expand")),
]

const emptyWalk: ReadonlyArray<Step> = [
  opening("empty-clients", "No clients connected."),
  step("empty-tracer", keys("]"), shows("No spans yet.")),
  step("empty-operations", keys("v"), shows("No span names yet.")),
  step("empty-heatmap", keys("v"), shows("No ended spans yet.")),
  step("empty-waterfall", keys("v"), shows("</> pan")),
  step("empty-flame", keys("v"), shows("Flame · all traces")),
  step("empty-metrics", keys("]"), shows("Metrics · Tree")),
  step("empty-charts", keys("v"), shows("v shift+v view 2/2")),
  step("empty-context", keys("]"), shows("Effect Context")),
  step("empty-stack", keys("]"), shows("Span Stack")),
  step("empty-fibers", keys("]"), shows("Selected fiber")),
  step("empty-breakpoints", keys("]"), shows("Selected value")),
]

const remappedKeys = { leader: "ctrl+a", surface_next: "n", view_next: "w", pane_next: "ctrl+o", value_copy: "c" }

const remappedWalk: ReadonlyArray<Step> = [
  opening("remapped-clients", "ctrl+a menu"),
  step("remapped-help", keys("?"), shows("╭─ Help ─")),
  step("remapped-help-down", keys("j", "j", "j"), hides("General")),
  step("remapped-help-closed", keys("ESCAPE"), shows("ctrl+a menu")),
  step("remapped-which-key", ctrl("a"), shows("╭─ ctrl+a ─")),
  step("remapped-which-key-sections", keys("p"), shows("╭─ ctrl+a p ─")),
  step("remapped-which-key-closed", keys("ESCAPE"), shows("ctrl+a menu")),
  step("remapped-tracer", keys("n"), shows("· Report.export")),
  step("remapped-operations", keys("w"), shows("Operations · by span name")),
  step("remapped-details", ctrl("o"), shows("j/k scroll")),
  notice("remapped-copy", keys("c"), "Copied the Checkout.submit row"),
]

type Session = { readonly name: string; readonly layer: AppLayer; readonly walk: ReadonlyArray<Step> }

const sessions: ReadonlyArray<Session> = [
  { name: "populated", layer: CensusApp.censusApp(), walk: populatedWalk },
  { name: "empty", layer: CensusApp.emptyCensusApp, walk: emptyWalk },
  { name: "remapped", layer: CensusApp.censusApp({ keybinds: remappedKeys }), walk: remappedWalk },
]

const sizes = [
  [160, 40],
  [120, 35],
  [80, 24],
] as const

const writeFrame = (directory: string, file: string, frame: Frame) =>
  onDisk(
    FileSystem.FileSystem.use((fs) =>
      fs
        .makeDirectory(directory, { recursive: true })
        .pipe(
          Effect.andThen(fs.writeFileString(`${directory}/${file}.txt`, frame.text)),
          Effect.andThen(fs.writeFileString(`${directory}/${file}.spans.txt`, `${frame.spans}\n`)),
        ),
    ),
  )

const firstNumberOf = (session: Session) =>
  Array.reduce(
    Array.takeWhile(sessions, (other) => other !== session),
    0,
    (count, other) => count + other.walk.length,
  )

describe.skipIf(Option.isNone(CensusApp.censusDirectory))("frame census", () => {
  beforeAll(() => {
    const { timeZone, locale } = Intl.DateTimeFormat().resolvedOptions()

    expect({ timeZone, locale }).toEqual({ timeZone: "UTC", locale: "en-US" })

    CensusApp.freezeSystemTime()
  })

  afterAll(CensusApp.thawSystemTime)

  for (const [width, height] of sizes) {
    for (const session of sessions) {
      test(`${width}x${height} ${session.name}`, async () => {
        const directory = `${Option.getOrElse(CensusApp.censusDirectory, () => "")}/${width}x${height}`
        const setup = await AppSession.startSession(session.layer, { width, height })

        await AppSession.inOrder(session.walk, async (walked, index) => {
          const reached = walked.outcome(setup)

          await walked.run(setup)
          await reached()

          const number = `${firstNumberOf(session) + index}`.padStart(3, "0")

          await writeFrame(directory, `${number}-${walked.name}`, await settled(setup))

          const expiring = Option.getOrUndefined(walked.expires)

          if (expiring !== undefined) {
            await frameWithout(setup, expiring)
          }
        })
      }, 120_000)
    }
  }
})
