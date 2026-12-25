import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as String from "effect/String"
import * as TestHost from "effect/ui/testing/TestHost"
import { fileURLToPath } from "node:url"

import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import type { AppConfig } from "@efftui/config/AppConfig.ts"
import { DebugAuthority, debugAuthorityLayer } from "@efftui/debugger/DebugAuthority.ts"
import * as Inspectable from "@efftui/debugger/fixtures/inspectable-process.ts"
import { appConfigTestLayer } from "@efftui/testing/app-layer.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import { belowSession } from "@efftui/testing/debug-panes.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { DebugControl, debugControlLayer } from "./control.ts"
import { phaseOf } from "./panel.ts"
import type { PanelModel } from "./panel.ts"
import { visibleRows } from "./tree.ts"
import type { TreeRow } from "./tree.ts"
import { BreakpointsPane } from "./views/breakpoints/BreakpointsPane.ts"
import { ContextPane } from "./views/context/ContextPane.ts"
import { FibersPane } from "./views/fibers/FibersPane.ts"
import { SpanStackPane } from "./views/stack/SpanStackPane.ts"

const panelServices = (config: Layer.Layer<AppConfig>) =>
  Layer.mergeAll(
    debugControlLayer.pipe(Layer.provideMerge(debugAuthorityLayer)),
    config,
    commandRequestsLayer,
    TestComponent.componentHost,
    Logger.layer([]),
  )

const it = appConfigTestLayer().pipe(panelServices, testEffect)

const itIgnoringInnerSpans = appConfigTestLayer({
  debug: { spanStackIgnoreList: ["fixture.unused", "fixture.in*"] },
}).pipe(panelServices, testEffect)

const shown = { focus: "main", active: true } as const

const mountContext = TestHost.mount(ContextPane.pipe(belowSession), shown)

const mountSpanStack = TestHost.mount(SpanStackPane.pipe(belowSession), shown)

const mountFibers = TestHost.mount(FibersPane.pipe(belowSession), shown)

const mountBreakpoints = TestHost.mount(BreakpointsPane.pipe(belowSession), shown)

type MountedPanel = { readonly model: () => PanelModel | undefined }

const fixturePath = (fixture: string) => fileURLToPath(new URL(`../debugger/fixtures/${fixture}`, import.meta.url))

const attachTo = Effect.fnUntraced(function* (runtime: Inspectable.InspectorRuntime, fixture: string) {
  const debuggee = yield* Inspectable.spawnInspectable(runtime, fixture)
  const control = yield* DebugControl

  yield* control.attach(debuggee.url)
})

const resumeDebuggee = Effect.gen(function* () {
  const { attachmentGeneration } = yield* DebugAuthority.use((authority) => authority.status)

  yield* DebugControl.use((control) => control.resume(attachmentGeneration))
})

type PanelView = { readonly phase: string; readonly rows: ReadonlyArray<TreeRow>; readonly cursor: number }

const panelView = (model: PanelModel): PanelView => ({
  phase: phaseOf(model.stage),
  rows: visibleRows(model.tree),
  cursor: model.tree.cursor,
})

const rowsOf = (view: PanelView) =>
  Array.map(
    view.rows,
    (row) => `${"  ".repeat(row.depth)}${row.node.label}${row.node.detail === "" ? "" : `: ${row.node.detail}`}`,
  )

const reachView = (pane: MountedPanel, predicate: (view: PanelView) => boolean) =>
  TestComponent.reach(pane, (model) => predicate(panelView(model))).pipe(Effect.map(panelView))

const isCaptured = (view: PanelView) => view.phase === "captured"

const showing = (row: string) => (view: PanelView) => Array.contains(rowsOf(view), row)

const moveTo = Effect.fnUntraced(function* (pane: MountedPanel, label: (row: string) => boolean) {
  const view = panelView(TestComponent.modelOf(pane))
  const index = Function.pipe(view, rowsOf, Array.findFirstIndex(label), Option.getOrThrow)
  const offset = index - view.cursor

  yield* TestComponent.press(
    ...Array.filter(
      Array.makeBy(Math.abs(offset), () => (offset > 0 ? "tree.down" : "tree.up")),
      () => offset !== 0,
    ),
  )
})

describe.each<Inspectable.InspectorRuntime>(["node", "bun"])("debug panels on a %s program", (runtime) => {
  it.live(
    "Effect Context lists the paused fiber's services and expands one lazily",
    () =>
      Effect.gen(function* () {
        yield* attachTo(runtime, "pausing-program.ts")
        const pane = yield* mountContext

        yield* reachView(pane, showing(`${Inspectable.greeterKeyIn("pausing-program")}: Object`))
        yield* moveTo(pane, String.startsWith(Inspectable.greeterKeyIn("pausing-program")))
        yield* TestComponent.press("tree.toggle")
        const expanded = yield* reachView(pane, showing('  greeting: "hello"'))

        expect(Array.filter(rowsOf(expanded), String.includes("reet"))).toEqual([
          `${Inspectable.greeterKeyIn("pausing-program")}: Object`,
          '  greeting: "hello"',
        ])
      }),
    Inspectable.debuggeeTestTimeout,
  )

  it.live(
    "Effect Context empties when the program resumes",
    () =>
      Effect.gen(function* () {
        yield* attachTo(runtime, "pausing-program.ts")
        const pane = yield* mountContext

        yield* reachView(pane, isCaptured)
        yield* resumeDebuggee
        const resumed = yield* reachView(pane, (view) => view.phase === "waiting")

        expect(resumed.rows).toEqual([])
      }),
    Inspectable.debuggeeTestTimeout,
  )

  it.live(
    "Span Stack lists the paused spans innermost first with their call sites and attributes",
    () =>
      Effect.gen(function* () {
        yield* attachTo(runtime, "pausing-program.ts")
        const pane = yield* mountSpanStack

        const captured = yield* reachView(pane, isCaptured)
        yield* TestComponent.press("tree.toggle")
        const expanded = yield* reachView(pane, (view) => view.rows.length === 3)

        expect(rowsOf(captured)).toEqual([
          "fixture.inner: pausing-program.ts:16:10",
          "fixture.outer: pausing-program.ts:17:10",
        ])
        expect(rowsOf(expanded)).toEqual([
          "fixture.inner: pausing-program.ts:16:10",
          "  fixture.attempt: 1",
          "fixture.outer: pausing-program.ts:17:10",
        ])
      }),
    Inspectable.debuggeeTestTimeout,
  )

  it.live(
    "Fibers lists the paused fiber with its span, metadata, span attributes and forked child, and interrupts the child",
    () =>
      Effect.gen(function* () {
        yield* attachTo(runtime, "pausing-program.ts")
        const pane = yield* mountFibers

        yield* reachView(
          pane,
          (view) => isCaptured(view) && Array.some(rowsOf(view), String.endsWith("(current): fixture.inner")),
        )
        yield* moveTo(pane, String.endsWith("(current): fixture.inner"))
        yield* TestComponent.press("tree.toggle")
        const expanded = yield* reachView(pane, (view) => Array.some(rowsOf(view), String.startsWith("  First Seen: ")))
        const expandedRows = rowsOf(expanded)

        const current = Function.pipe(
          expandedRows,
          Array.findFirstIndex(String.endsWith("(current): fixture.inner")),
          Option.getOrThrow,
        )

        const details = Function.pipe(expandedRows, Array.drop(current + 1), Array.take(6))
        const child = details[5] ?? ""

        yield* moveTo(pane, (row) => row === child)
        yield* TestComponent.press("fiber.interrupt")

        const afterInterrupt = yield* reachView(
          pane,
          (view) => isCaptured(view) && !Function.pipe(view, showing(child)),
        )

        expect(Function.pipe(details, Array.take(4), Array.map(String.replace(/: .*/, "")))).toEqual([
          "  First Seen",
          "  Seen For",
          "  Interruptible",
          "  Interrupted",
        ])
        expect(Function.pipe(details, Array.drop(2), Array.take(3))).toEqual([
          "  Interruptible: true",
          "  Interrupted: false",
          "  fixture.attempt: 1",
        ])
        expect(child).toMatch(/^ {2}Fiber#\d+$/)
        expect(Array.filter(rowsOf(afterInterrupt), (row) => row.trim() === child.trim())).toEqual([])
      }),
    Inspectable.debuggeeTestTimeout,
  )

  it.live(
    "Breakpoints arms pause on defects, then reveals the defect and where it was raised",
    () =>
      Effect.gen(function* () {
        yield* attachTo(runtime, "defect-program.ts")
        const pane = yield* mountBreakpoints

        const unarmed = yield* reachView(pane, showing("☐ Pause debug on defects"))
        yield* TestComponent.press("debug.pause-on-defects")
        const revealed = yield* reachView(pane, (view) => view.rows.length === 2)
        const maybeLocation = Option.flatMap(TestComponent.modelOf(pane).reveal, (reveal) => reveal.location)

        expect(rowsOf(unarmed)).toEqual(["☐ Pause debug on defects"])
        expect(Array.map(rowsOf(revealed), (row) => row.split("\n")[0])).toEqual([
          "☑ Pause debug on defects",
          "Fiber Defect: Error: fixture defect",
        ])
        expect(maybeLocation).toEqual(Option.some({ path: fixturePath("defect-program.ts"), line: 10, column: 73 }))
      }),
    Inspectable.debuggeeTestTimeout,
  )

  it.live(
    "Breakpoints forgets the revealed defect and its location when the program resumes",
    () =>
      Effect.gen(function* () {
        yield* attachTo(runtime, "defect-program.ts")
        const pane = yield* mountBreakpoints

        yield* reachView(pane, showing("☐ Pause debug on defects"))
        yield* TestComponent.press("debug.pause-on-defects")
        yield* reachView(pane, (view) => view.rows.length === 2)
        yield* resumeDebuggee
        const resumed = yield* TestComponent.reach(pane, (model) => panelView(model).rows.length === 1)

        expect(rowsOf(panelView(resumed))).toEqual(["☑ Pause debug on defects"])
        expect(resumed.reveal).toEqual(Option.none())
      }),
    Inspectable.debuggeeTestTimeout,
  )

  it.live(
    "Breakpoints expands the revealed defect into its message and stack",
    () =>
      Effect.gen(function* () {
        yield* attachTo(runtime, "defect-program.ts")
        const pane = yield* mountBreakpoints

        yield* reachView(pane, showing("☐ Pause debug on defects"))
        yield* TestComponent.press("debug.pause-on-defects")
        yield* reachView(pane, (view) => view.rows.length === 2)
        yield* moveTo(pane, String.startsWith("Fiber Defect"))
        yield* TestComponent.press("tree.toggle")
        const expanded = yield* reachView(pane, (view) => view.rows.length > 2)
        const defectFields = Array.filter(rowsOf(expanded), String.startsWith("  "))

        const stack = Function.pipe(
          defectFields,
          Array.findFirst(String.startsWith("  stack: ")),
          Option.getOrElse(() => "no stack row"),
        )

        expect(defectFields).toContain('  message: "fixture defect"')
        expect(stack).toStartWith('  stack: "Error')
        expect(stack).toContain("defect-program.ts:10:")
      }),
    Inspectable.debuggeeTestTimeout,
  )
})

describe("a large program on node", () => {
  it.live(
    "Fibers captures every tracked fiber of a program running hundreds, each listed once at the top level",
    () =>
      Effect.gen(function* () {
        yield* attachTo("node", "many-fibers-program.ts")
        const pane = yield* mountFibers

        const captured = yield* reachView(pane, (view) => isCaptured(view) && view.rows.length > 300)
        const labels = Array.map(captured.rows, (row) => row.node.label)

        expect(labels).toEqual(Array.dedupe(labels))
        expect(Array.filter(labels, String.endsWith("(current)"))).toEqual([
          expect.stringMatching(/^Fiber#\d+ \(current\)$/),
        ])
      }),
    Inspectable.debuggeeTestTimeout,
  )
})

itIgnoringInnerSpans.live(
  "Span Stack folds spans matching the ignore list into one row until the list is turned off",
  () =>
    Effect.gen(function* () {
      yield* attachTo("node", "pausing-program.ts")
      const pane = yield* mountSpanStack

      const ignoring = yield* reachView(pane, isCaptured)
      yield* TestComponent.press("span-stack.ignore-list")

      const everything = yield* reachView(
        pane,
        (view) => view.rows.length === 2 && !Function.pipe(view, showing("…ignored…")),
      )

      expect(rowsOf(ignoring)).toEqual(["…ignored…", "fixture.outer: pausing-program.ts:17:10"])
      expect(rowsOf(everything)).toEqual([
        "fixture.inner: pausing-program.ts:16:10",
        "fixture.outer: pausing-program.ts:17:10",
      ])
    }),
  Inspectable.debuggeeTestTimeout,
)
