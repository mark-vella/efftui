import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import { fileURLToPath } from "node:url"
import type { AnyActorRef } from "xstate"

import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import type { AppConfig } from "@efftui/config/AppConfig.ts"
import { DebugAuthority, debugAuthorityLayer } from "@efftui/debugger/DebugAuthority.ts"
import { debuggeeTestTimeout, greeterKeyIn, spawnInspectable } from "@efftui/debugger/fixtures/inspectable-process.ts"
import type { InspectorRuntime } from "@efftui/debugger/fixtures/inspectable-process.ts"
import { appConfigTestLayer } from "@efftui/testing/app-layer.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"

import { DebugControl, debugControlLayer } from "./control.ts"
import { phaseOf } from "./panel.ts"
import type { PanelContext, PanelState } from "./panel.ts"
import { visibleRows } from "./tree.ts"
import type { TreeRow } from "./tree.ts"
import { breakpointsPanelMachine } from "./views/breakpoints/machine.ts"
import { contextPanelMachine } from "./views/context/machine.ts"
import { fibersPanelMachine } from "./views/fibers/machine.ts"
import { spanStackPanelMachine } from "./views/stack/machine.ts"

const panelServices = (config: Layer.Layer<AppConfig>) =>
  Layer.mergeAll(
    debugControlLayer.pipe(Layer.provideMerge(debugAuthorityLayer)),
    config,
    commandRequestsLayer,
    Logger.layer([]),
  )

const it = appConfigTestLayer().pipe(panelServices, testEffect)

const itIgnoringInnerSpans = appConfigTestLayer({
  debug: { spanStackIgnoreList: ["fixture.unused", "fixture.in*"] },
}).pipe(panelServices, testEffect)

const fixturePath = (fixture: string) => fileURLToPath(new URL(`../debugger/fixtures/${fixture}`, import.meta.url))

const attachTo = Effect.fnUntraced(function* (runtime: InspectorRuntime, fixture: string) {
  const debuggee = yield* spawnInspectable(runtime, fixture)
  const control = yield* DebugControl

  yield* control.attach(debuggee.url)
})

const resumeDebuggee = Effect.gen(function* () {
  const { attachmentGeneration } = yield* DebugAuthority.use((authority) => authority.status)

  yield* DebugControl.use((control) => control.resume(attachmentGeneration))
})

type PanelView = { readonly phase: string; readonly rows: ReadonlyArray<TreeRow>; readonly cursor: number }

const panelView = ({ context, value }: { readonly context: PanelContext; readonly value: PanelState }): PanelView => ({
  phase: phaseOf(value),
  rows: visibleRows(context.tree),
  cursor: context.tree.cursor,
})

const rowsOf = (view: PanelView) =>
  view.rows.map(
    (row) => `${"  ".repeat(row.depth)}${row.node.label}${row.node.detail === "" ? "" : `: ${row.node.detail}`}`,
  )

const reach = (actor: AnyActorRef, predicate: (view: PanelView) => boolean) =>
  waitFor(actor, (snapshot) => predicate(panelView(snapshot)), { timeout: "5 seconds" }).pipe(Effect.map(panelView))

const isCaptured = (view: PanelView) => view.phase === "captured"

const showing = (row: string) => (view: PanelView) => rowsOf(view).includes(row)

const moveTo = Effect.fnUntraced(function* (actor: AnyActorRef, label: (row: string) => boolean) {
  const view = panelView(actor.getSnapshot())
  const index = rowsOf(view).findIndex(label)
  const offset = index - view.cursor

  yield* Effect.forEach(
    Array.filter(
      Array.makeBy(Math.abs(offset), () => offset),
      (step) => step !== 0,
    ),
    (step) => send(actor, { type: step > 0 ? "CURSOR.NEXT" : "CURSOR.PREV" }),
    { concurrency: 1 },
  )
})

describe.each<InspectorRuntime>(["node", "bun"])("debug panels on a %s program", (runtime) => {
  it.live(
    "Effect Context lists the paused fiber's services and expands one lazily",
    () =>
      Effect.gen(function* () {
        yield* attachTo(runtime, "pausing-program.ts")
        const actor = yield* createEffectActor(contextPanelMachine)

        yield* reach(actor, showing(`${greeterKeyIn("pausing-program")}: Object`))
        yield* moveTo(actor, (row) => row.startsWith(greeterKeyIn("pausing-program")))
        yield* send(actor, { type: "NODE.TOGGLE" })
        const expanded = yield* reach(actor, showing('  greeting: "hello"'))

        expect(rowsOf(expanded).filter((row) => row.includes("reet"))).toEqual([
          `${greeterKeyIn("pausing-program")}: Object`,
          '  greeting: "hello"',
        ])
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "Effect Context empties when the program resumes",
    () =>
      Effect.gen(function* () {
        yield* attachTo(runtime, "pausing-program.ts")
        const actor = yield* createEffectActor(contextPanelMachine)

        yield* reach(actor, isCaptured)
        yield* resumeDebuggee
        const resumed = yield* reach(actor, (view) => view.phase === "waiting")

        expect(resumed.rows).toEqual([])
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "Span Stack lists the paused spans innermost first with their call sites and attributes",
    () =>
      Effect.gen(function* () {
        yield* attachTo(runtime, "pausing-program.ts")
        const actor = yield* createEffectActor(spanStackPanelMachine)

        const captured = yield* reach(actor, isCaptured)
        yield* send(actor, { type: "NODE.TOGGLE" })
        const expanded = yield* reach(actor, (view) => view.rows.length === 3)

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
    debuggeeTestTimeout,
  )

  it.live(
    "Fibers lists the paused fiber with its span, metadata, span attributes and forked child, and interrupts the child",
    () =>
      Effect.gen(function* () {
        yield* attachTo(runtime, "pausing-program.ts")
        const actor = yield* createEffectActor(fibersPanelMachine)

        yield* reach(
          actor,
          (view) => isCaptured(view) && rowsOf(view).some((row) => row.endsWith("(current): fixture.inner")),
        )
        yield* moveTo(actor, (row) => row.endsWith("(current): fixture.inner"))
        yield* send(actor, { type: "NODE.TOGGLE" })
        const expanded = yield* reach(actor, (view) => rowsOf(view).some((row) => row.startsWith("  First Seen: ")))
        const current = rowsOf(expanded).findIndex((row) => row.endsWith("(current): fixture.inner"))
        const details = rowsOf(expanded).slice(current + 1, current + 7)
        const child = details[5] ?? ""

        yield* moveTo(actor, (row) => row === child)
        yield* send(actor, { type: "FIBER.INTERRUPT" })
        const afterInterrupt = yield* reach(actor, (view) => isCaptured(view) && !rowsOf(view).includes(child))

        expect(details.slice(0, 4).map((row) => row.replace(/: .*/, ""))).toEqual([
          "  First Seen",
          "  Seen For",
          "  Interruptible",
          "  Interrupted",
        ])
        expect(details.slice(2, 5)).toEqual(["  Interruptible: true", "  Interrupted: false", "  fixture.attempt: 1"])
        expect(child).toMatch(/^ {2}Fiber#\d+$/)
        expect(rowsOf(afterInterrupt).filter((row) => row.trim() === child.trim())).toEqual([])
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "Breakpoints arms pause on defects, then reveals the defect and where it was raised",
    () =>
      Effect.gen(function* () {
        yield* attachTo(runtime, "defect-program.ts")
        const actor = yield* createEffectActor(breakpointsPanelMachine)

        const unarmed = yield* reach(actor, showing("☐ Pause debug on defects"))
        yield* send(actor, { type: "PAUSE_ON_DEFECTS.TOGGLE" })
        const revealed = yield* reach(actor, (view) => view.rows.length === 2)
        const location = Option.flatMap(actor.getSnapshot().context.reveal, (reveal) => reveal.location)

        expect(rowsOf(unarmed)).toEqual(["☐ Pause debug on defects"])
        expect(rowsOf(revealed).map((row) => row.split("\n")[0])).toEqual([
          "☑ Pause debug on defects",
          "Fiber Defect: Error: fixture defect",
        ])
        expect(location).toEqual(Option.some({ path: fixturePath("defect-program.ts"), line: 10, column: 73 }))
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "Breakpoints forgets the revealed defect and its location when the program resumes",
    () =>
      Effect.gen(function* () {
        yield* attachTo(runtime, "defect-program.ts")
        const actor = yield* createEffectActor(breakpointsPanelMachine)

        yield* reach(actor, showing("☐ Pause debug on defects"))
        yield* send(actor, { type: "PAUSE_ON_DEFECTS.TOGGLE" })
        yield* reach(actor, (view) => view.rows.length === 2)
        yield* resumeDebuggee
        const resumed = yield* waitFor(actor, (snapshot) => panelView(snapshot).rows.length === 1)

        expect(rowsOf(panelView(resumed))).toEqual(["☑ Pause debug on defects"])
        expect(resumed.context.reveal).toEqual(Option.none())
      }),
    debuggeeTestTimeout,
  )

  it.live(
    "Breakpoints expands the revealed defect into its message and stack",
    () =>
      Effect.gen(function* () {
        yield* attachTo(runtime, "defect-program.ts")
        const actor = yield* createEffectActor(breakpointsPanelMachine)

        yield* reach(actor, showing("☐ Pause debug on defects"))
        yield* send(actor, { type: "PAUSE_ON_DEFECTS.TOGGLE" })
        yield* reach(actor, (view) => view.rows.length === 2)
        yield* moveTo(actor, (row) => row.startsWith("Fiber Defect"))
        yield* send(actor, { type: "NODE.TOGGLE" })
        const expanded = yield* reach(actor, (view) => view.rows.length > 2)
        const defectFields = rowsOf(expanded).filter((row) => row.startsWith("  "))
        const stack = defectFields.find((row) => row.startsWith("  stack: ")) ?? "no stack row"

        expect(defectFields).toContain('  message: "fixture defect"')
        expect(stack).toStartWith('  stack: "Error')
        expect(stack).toContain("defect-program.ts:10:")
      }),
    debuggeeTestTimeout,
  )
})

describe("a large program on node", () => {
  it.live(
    "Fibers captures every tracked fiber of a program running hundreds, each listed once at the top level",
    () =>
      Effect.gen(function* () {
        yield* attachTo("node", "many-fibers-program.ts")
        const actor = yield* createEffectActor(fibersPanelMachine)

        const captured = yield* reach(actor, (view) => isCaptured(view) && view.rows.length > 300)
        const labels = captured.rows.map((row) => row.node.label)

        expect(labels).toEqual(Array.dedupe(labels))
        expect(labels.filter((label) => label.endsWith("(current)"))).toEqual([
          expect.stringMatching(/^Fiber#\d+ \(current\)$/),
        ])
      }),
    debuggeeTestTimeout,
  )
})

itIgnoringInnerSpans.live(
  "Span Stack folds spans matching the ignore list into one row until the list is turned off",
  () =>
    Effect.gen(function* () {
      yield* attachTo("node", "pausing-program.ts")
      const actor = yield* createEffectActor(spanStackPanelMachine)

      const ignoring = yield* reach(actor, isCaptured)
      yield* send(actor, { type: "IGNORE_LIST.TOGGLE" })
      const everything = yield* reach(actor, (view) => view.rows.length === 2 && !showing("…ignored…")(view))

      expect(rowsOf(ignoring)).toEqual(["…ignored…", "fixture.outer: pausing-program.ts:17:10"])
      expect(rowsOf(everything)).toEqual([
        "fixture.inner: pausing-program.ts:16:10",
        "fixture.outer: pausing-program.ts:17:10",
      ])
    }),
  debuggeeTestTimeout,
)
