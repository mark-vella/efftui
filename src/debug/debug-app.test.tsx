import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"

import { appLayerOn, appLayerWith } from "@efftui/app/runtime.ts"
import type { AppLayer } from "@efftui/app/runtime.ts"
import type { SurfaceId } from "@efftui/app/surfaces.ts"
import { AppConfig } from "@efftui/config/AppConfig.ts"
import { DebuggeeState, FiberNotFound, InstrumentationFailed, RemoteValue } from "@efftui/debugger/EffectDebugger.ts"
import type { FiberId, Variable } from "@efftui/debugger/EffectDebugger.ts"
import { Terminal } from "@efftui/terminal/Terminal.ts"
import {
  frameShowing,
  letTimePass,
  nextFrame,
  noticeRow,
  press,
  pressEach,
  pressLeader,
  startSession,
} from "@efftui/testing/app-session.ts"
import type { Key } from "@efftui/testing/app-session.ts"
import {
  checkoutFibers,
  checkoutSession,
  attachableTo,
  gatewayValue,
  heldByAgent,
} from "@efftui/testing/debug-session.ts"
import { framedRows } from "@efftui/testing/frames.ts"
import { attachArmed, awaitPausedSession, showFocused } from "@efftui/testing/populated-app.ts"
import type { BuiltInThemeId } from "@efftui/theme/catalog.ts"
import { contrast } from "@efftui/theme/contrast.ts"
import type { TestRendererSetup } from "@opentui/core/testing"

setDefaultTimeout(Duration.toMillis(Duration.seconds(20)))

const squeezed = (row: string) => row.replaceAll(/(\S) {2,}/g, "$1  ").trimEnd()

const rowsOf = (setup: TestRendererSetup, title: string) => Array.map(framedRows(setup, title), squeezed)

const titleOf = (setup: TestRendererSetup, prefix: string) =>
  Option.getOrElse(
    Option.map(
      Array.findFirst(
        Array.flatMap(setup.captureCharFrame().split("\n"), (row) => row.split("┐┌")),
        (part) => part.replace(/^┌/, "").startsWith(`─ ${prefix}`),
      ),
      (part) => part.replace(/^┌/, "").slice(2).split(" ─")[0] ?? "",
    ),
    () => "no such pane",
  )

const openPaused = async (
  surface: SurfaceId,
  size: { readonly width: number; readonly height: number },
  base: AppLayer = appLayerOn(0),
) => {
  const setup = await startSession(attachableTo(checkoutSession, { base }), size)

  await attachArmed(setup)
  await showFocused(setup, surface)
  await frameShowing(setup, "Paused on a defect raised at payment.ts:84:12. Resume with")
  await frameShowing(setup, "rows 1–")

  return setup
}

const inOrder = async <A, B>(items: ReadonlyArray<A>, f: (item: A) => Promise<B>): Promise<ReadonlyArray<B>> =>
  Array.match(items, {
    onEmpty: async () => [],
    onNonEmpty: async ([first, ...rest]) => [await f(first), ...(await inOrder(rest, f))],
  })

const panes = [
  { surface: "context", main: "Effect Context · paused fiber", details: "Selected service" },
  { surface: "span-stack", main: "Span Stack · paused fiber", details: "Selected frame" },
  { surface: "fibers", main: "Fibers · 4 tracked", details: "Selected fiber" },
  { surface: "breakpoints", main: "Breakpoints", details: "Selected value" },
] as const

describe("the debug sections over a program paused on a defect", () => {
  test.each([...panes])(
    "at 160x40 $main opens with the shared defect notice and shows its selected row in $details",
    async ({ surface, main, details }) => {
      const setup = await openPaused(surface, { width: 160, height: 40 })

      expect([titleOf(setup, main.split(" ")[0] ?? ""), rowsOf(setup, main)[0], titleOf(setup, "Selected")]).toEqual([
        main,
        "Paused on a defect raised at payment.ts:84:12. Resume with ctrl+x d p.",
        details,
      ])
    },
  )

  test("Context shows the selected service's key, current fiber and its whole multi-line value, wrapped", async () => {
    const setup = await openPaused("context", { width: 160, height: 40 })
    const details = rowsOf(setup, "Selected service")

    expect(details.slice(0, 8)).toEqual([
      "app/PaymentGateway",
      "A service in the paused fiber's context.",
      "",
      "Key  app/PaymentGateway",
      "Props  not loaded",
      "Fiber  Fiber#14 (current)",
      "Services have no source location.",
      "",
    ])
    expect(details.slice(8, 15)).toEqual([
      "Value",
      "PaymentGateway {",
      '  baseUrl: "https://pay.example.test",',
      "  timeout: 5000,",
      "  retryPolicy: { attempts: 3, backoff: 'exponential',",
      " jitter: true, limit: 'a long limit that runs on' }",
      "}",
    ])
  })

  test("Stack shows the innermost still-open span, its location, IDs, attributes and position", async () => {
    const setup = await openPaused("span-stack", { width: 160, height: 40 })

    expect(rowsOf(setup, "Selected frame").slice(0, 11)).toEqual([
      "Http.awaitResponse",
      "The innermost span still open at the defect: the",
      "spans the dying fiber opened have ended.",
      "",
      "Location  …me/someone/projects/shop/src/http.ts:212:9",
      "Span  4bf92f3577b34da6",
      "Trace  a3ce929d0e0e47364bf92f3577b34da6",
      "Attrs  1 · http.status_code",
      "Frame  1 of 3",
      "Fiber  Fiber#14 (current)",
      "",
    ])
    expect(rowsOf(setup, "Span Stack · paused fiber").slice(3, 7)).toEqual([
      "",
      "▸ Http.awaitResponse  http.ts:212:9",
      "  Payment.authorize",
      "  external span  b7ad6b7169203331",
    ])
  })

  test("Fibers starts on the current fiber, and its details name its span, children and seen-for", async () => {
    const setup = await openPaused("fibers", { width: 160, height: 40 })

    expect(rowsOf(setup, "Selected fiber").slice(0, 11)).toEqual([
      "Fiber#14 (current)",
      "The fiber that raised the defect.",
      "",
      "Span  Payment.authorize",
      "Location  …someone/projects/shop/src/payment.ts:84:12",
      "Children  2 · Fiber#15, Fiber#40 (not tracked)",
      "Seen for  186ms",
      expect.stringMatching(/^Seen at {2}\S/),
      "Interruptible, and no interruption requested.",
      "Seen for is wall-clock time since the debugger first",
      "saw the fiber run, pauses included.",
    ])
  })

  test("Breakpoints shows the defect value with where it was raised and the setting", async () => {
    const setup = await openPaused("breakpoints", { width: 160, height: 40 })

    await press(setup, "j")

    expect(rowsOf(setup, "Selected value").slice(0, 10)).toEqual([
      "Fiber Defect",
      "The value the defect carried, revealed where it was",
      "raised.",
      "",
      "Location  …someone/projects/shop/src/payment.ts:84:12",
      "Fiber  Fiber#14 (current)",
      "Pause on  defects on",
      "",
      "Value",
      "PaymentDeclined: insufficient funds",
    ])
  })
})

describe("the debug details region", () => {
  test("tab focuses it, j moves its line cursor, and y copies the raw line while the main selection stays", async () => {
    const setup = await openPaused("span-stack", { width: 160, height: 40 })

    await pressEach(setup, ["TAB", "j", "j", "j", "j"])
    await press(setup, "y")

    const copiedId = noticeRow(setup)

    await pressEach(setup, ["j", "j", "j", "j", "j", "j", "j", "j", "j", "j", "j", "j", "k", "k", "k", "k"])
    await pressEach(
      setup,
      Array.makeBy(20, (): Key => "k"),
    )
    await press(setup, "y")

    expect([copiedId, noticeRow(setup)]).toEqual([
      " Copied the span ID: 4bf92f3577b34da6",
      " Copied the span name: Http.awaitResponse",
    ])
    expect(rowsOf(setup, "Span Stack · paused fiber")[4]).toBe("▸ Http.awaitResponse  http.ts:212:9")
  })

  test("y on a wrapped value line copies the whole raw value, line breaks included", async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])

    const setup = await openPaused(
      "context",
      { width: 160, height: 40 },
      appLayerOn(0, Terminal.layerRecording(copies)),
    )

    await pressEach(setup, ["TAB", ...Array.makeBy(10, (): Key => "j")])
    await press(setup, "y")

    expect(Ref.getUnsafe(copies)).toEqual([gatewayValue])
  })

  test("the details cursor starts over at the top when the main selection moves to another row", async () => {
    const setup = await openPaused("span-stack", { width: 160, height: 40 })

    await pressEach(setup, ["TAB", "j", "j", "j", "j", "TAB", "j", "TAB", "y"])

    expect(noticeRow(setup)).toBe(" Copied the span name: Payment.authorize")
  })
})

const remapped = appLayerWith(
  AppConfig.layerTest({
    server: { port: 0 },
    keybinds: { fiber_interrupt: "d", tree_toggle: "space", debug_pause_resume: "<leader>r" },
  }),
)

describe("remapped debug keys", () => {
  test("drive the notice, the details hints and the interrupt itself", async () => {
    const interrupted = Ref.makeUnsafe<ReadonlyArray<FiberId>>([])

    const session = {
      ...checkoutSession,
      interruptFiber: (id: FiberId) =>
        Ref.update(interrupted, Array.append(id)).pipe(
          Effect.andThen(Effect.fail(FiberNotFound.make({ fiberId: id }))),
        ),
    }

    const setup = await startSession(attachableTo(session, { base: remapped }), { width: 160, height: 40 })

    await attachArmed(setup)
    await showFocused(setup, "fibers")
    await frameShowing(setup, "Fiber#14 (current)")
    await frameShowing(setup, "rows 1–")

    const notice = rowsOf(setup, "Fibers · 4 tracked")[0]
    const details = rowsOf(setup, "Selected fiber")
    const actions = details.slice(details.indexOf("Actions"), details.indexOf("Actions") + 4)

    await press(setup, "d")
    await frameShowing(
      setup,
      "fiber #14 is not tracked; check the current fiber list before choosing a fiber to interrupt",
    )

    expect([notice, ...actions, Ref.getUnsafe(interrupted).map(Number)]).toEqual([
      "Paused on a defect raised at payment.ts:84:12. Resume with ctrl+x r.",
      "Actions",
      "Interrupt · d",
      "Open source · o",
      "Expand · space",
      [14],
    ])
  })
})

describe("the debug sections at narrow sizes", () => {
  test.each([
    { width: 80, height: 24 },
    { width: 120, height: 35 },
  ])("at $width x $height every section keeps its notice whole, its rows and its overflow hint", async (size) => {
    const setup = await openPaused("context", size)

    const shown = await inOrder(panes, async ({ surface, main }) => {
      await showFocused(setup, surface)
      await frameShowing(setup, "Paused on a defect")
      await frameShowing(setup, "rows 1–")

      const rows = rowsOf(setup, main)

      return [
        rows[0],
        Option.getOrElse(
          Array.findFirst(rows, (row) => row.startsWith("rows ")),
          () => "no hint",
        ),
      ]
    })

    expect(shown).toEqual([
      ["Paused on a defect raised at payment.ts:84:12. Resume with ctrl+x d p.", "rows 1–2 of 2 · selected 1"],
      ["Paused on a defect raised at payment.ts:84:12. Resume with ctrl+x d p.", "rows 1–3 of 3 · selected 1"],
      ["Paused on a defect raised at payment.ts:84:12. Resume with ctrl+x d p.", "rows 1–4 of 4 · selected 2"],
      ["Paused on a defect raised at payment.ts:84:12. Resume with ctrl+x d p.", "rows 1–2 of 2 · selected 1"],
    ])
  })
})

const themed = (theme: BuiltInThemeId) => appLayerWith(AppConfig.layerTest({ theme, server: { port: 0 } }))

const illegibleText = (setup: TestRendererSetup) =>
  Array.filter(
    setup.captureSpans().lines.flatMap((line) => line.spans),
    (drawn) => /[\p{L}\p{N}]/u.test(drawn.text) && contrast(drawn.fg, drawn.bg) < 4.5,
  ).map((drawn) => `${JSON.stringify(drawn.text)}: ${contrast(drawn.fg, drawn.bg).toFixed(2)}`)

describe("the debug sections in contrasting themes", () => {
  test.each(["tokyo-night", "flexoki-light", "github-light"] satisfies ReadonlyArray<BuiltInThemeId>)(
    "in %s every text of every section, its selection and an interrupting fiber is legible in both focuses",
    async (theme) => {
      const setup = await startSession(attachableTo(checkoutSession, { base: themed(theme) }), {
        width: 160,
        height: 40,
      })

      await attachArmed(setup)

      const illegible = await inOrder(panes, async ({ surface }) => {
        await showFocused(setup, surface)
        await frameShowing(setup, "Paused on a defect")
        await pressEach(setup, surface === "fibers" ? ["j", "j"] : [])

        const onMain = illegibleText(setup)

        await pressEach(setup, ["TAB", "j"])

        const onDetails = illegibleText(setup)

        await press(setup, "TAB")

        return [...onMain, ...onDetails]
      })

      expect(Array.flatten(illegible)).toEqual([])
    },
  )
})

describe("the Fibers cursor", () => {
  test("stays on the fiber it was on when a new capture reorders the fibers", async () => {
    const captures = Ref.makeUnsafe(0)
    const [first, second, third, fourth] = checkoutFibers

    const session = {
      ...checkoutSession,
      fibers: Ref.getAndUpdate(captures, (count) => count + 1).pipe(
        Effect.map((count) =>
          count === 0
            ? checkoutFibers
            : Array.getSomes(Array.map([fourth, third, second, first], Option.fromNullishOr)),
        ),
      ),
      interruptFiber: (fiberId: FiberId) => Effect.fail(FiberNotFound.make({ fiberId })),
    }

    const setup = await startSession(attachableTo(session), { width: 160, height: 40 })

    await attachArmed(setup)
    await showFocused(setup, "fibers")
    await frameShowing(setup, "rows 1–4 of 4 · selected 2")
    await press(setup, "x")
    await frameShowing(
      setup,
      "fiber #14 is not tracked; check the current fiber list before choosing a fiber to interrupt",
    )
    await frameShowing(setup, "selected 3")

    expect(titleOf(setup, "Selected")).toBe("Selected fiber")
    expect(rowsOf(setup, "Selected fiber")[0]).toBe("Fiber#14 (current)")
  })
})

const longPath = `/app/src/${"long-source-file-name-".repeat(6)}.ts`

const longReason = "Break on a condition the inspector names at length ".repeat(3).trim()

const longPauses = [
  {
    pause: "a defect",
    session: {
      ...checkoutSession,
      takePauseReveal: Effect.map(checkoutSession.takePauseReveal, (reveal) => ({
        ...reveal,
        location: Option.some({ path: longPath, line: 123, column: 45 }),
      })),
    },
    state: DebuggeeState.Paused({ reason: "other", location: Option.none() }),
    notice: "Paused on a defect. Resume with ctrl+x d p.",
    location: `${longPath}:123:45`,
  },
  {
    pause: "a long reason",
    session: { ...checkoutSession, takePauseReveal: Effect.succeed({ location: Option.none(), values: [] }) },
    state: DebuggeeState.Paused({ reason: longReason, location: Option.some({ path: longPath, line: 7, column: 3 }) }),
    notice: "Paused. Resume with ctrl+x d p.",
    location: `${longPath}:7:3`,
  },
] as const

const sizes = [
  { width: 160, height: 40 },
  { width: 120, height: 35 },
  { width: 80, height: 24 },
] as const

describe("the debug notice over a long file name and pause reason", () => {
  test.each(Array.flatMap(sizes, (size) => Array.map(longPauses, (pause) => ({ ...size, ...pause }))))(
    "at $width x $height, paused on $pause, leaves out what does not fit whole and keeps the location in details",
    async ({ width, height, session, state, notice, location }) => {
      const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
      const base = appLayerOn(0, Terminal.layerRecording(copies))
      const setup = await startSession(attachableTo(session, { base, state }), { width, height })

      await attachArmed(setup)
      await showFocused(setup, "context")
      await frameShowing(setup, "rows 1–")

      const shown = rowsOf(setup, "Effect Context · paused fiber")[0]

      await showFocused(setup, "breakpoints")
      await frameShowing(setup, "Pause on defects")
      await pressEach(setup, ["TAB", ...Array.makeBy(40, (): Key => "j"), "k", "k", "k"])
      await press(setup, "y")

      expect([shown, ...Ref.getUnsafe(copies)]).toEqual([notice, location])
    },
  )
})

const revealFails = {
  ...checkoutSession,
  takePauseReveal: Effect.fail(
    InstrumentationFailed.make({ operation: "takePauseReveal", detail: "injected evaluate rejection" }),
  ),
}

const readFailure = "the Effect instrumentation failed in takePauseReveal: injected evaluate rejection"

describe("a pause whose defect read fails", () => {
  test.each([...sizes])(
    "at $width x $height every other section says the check failed and why, never no defect",
    async (size) => {
      const setup = await startSession(attachableTo(revealFails), size)

      await attachArmed(setup)

      const shown = await inOrder(panes.slice(0, 3), async ({ surface, main }) => {
        await showFocused(setup, surface)
        await frameShowing(setup, "defect check failed")

        const [notice, ...rest] = rowsOf(setup, main)

        return [notice, Array.join(rest.slice(1, 3), " ").startsWith(readFailure)]
      })

      expect(shown).toEqual(
        Array.makeBy(3, () => ["Paused (other); defect check failed. Resume with ctrl+x d p.", true]),
      )
    },
  )
})

const attribute = (name: string): Variable => ({ name, value: RemoteValue.Primitive({ display: `VALUE-${name}` }) })

const withAttributes = (attributes: ReadonlyArray<Variable>, current: number) =>
  Array.map(checkoutFibers, (fiber) => ({
    ...fiber,
    current: fiber.id === current,
    attributes: fiber.id === 14 ? attributes : fiber.attributes,
  }))

describe("the Fibers details over a recapture while Fibers is hidden", () => {
  test.each([
    { change: "reorders", later: ["beta", "alpha"], copied: ["VALUE-alpha", "VALUE-alpha"] },
    { change: "replaces", later: ["gamma", "beta"], copied: ["VALUE-alpha", "gamma"] },
  ])("keep their line only on the same variable when a recapture $change it", async ({ later, copied }) => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const captures = Ref.makeUnsafe(0)
    const interrupted = Deferred.makeUnsafe<void>()

    const session = {
      ...checkoutSession,
      fibers: Ref.getAndUpdate(captures, (count) => count + 1).pipe(
        Effect.map((count) =>
          count === 0
            ? withAttributes([attribute("alpha"), attribute("beta")], 14)
            : withAttributes(Array.map(later, attribute), 15),
        ),
      ),
      interruptFiber: () => Deferred.await(interrupted),
    }

    const base = appLayerOn(0, Terminal.layerRecording(copies))
    const setup = await startSession(attachableTo(session, { base }), { width: 160, height: 40 })

    await attachArmed(setup)
    await showFocused(setup, "fibers")
    await frameShowing(setup, "rows 1–4 of 4 · selected 2")
    await pressEach(setup, ["RETURN", "x", "j", "j", "j", "j", "j", "TAB", "j", "j", "j", "y"])
    await showFocused(setup, "context")
    await frameShowing(setup, "rows 1–")

    Deferred.doneUnsafe(interrupted, Effect.void)

    await frameShowing(setup, "Fiber#15 (current)")
    await showFocused(setup, "fibers")
    await frameShowing(setup, "Fiber#15 (current)")
    await press(setup, "y")

    expect(Ref.getUnsafe(copies)).toEqual(copied)
  })
})

const heldBy = (debugging: Parameters<typeof heldByAgent>[1] = {}) =>
  heldByAgent(checkoutSession, debugging).pipe(Layer.provideMerge(appLayerOn(0)))

const holderLine = /^agent:claude holds the debugger \(last seen \d+s ago\)$/

describe("a debugger an agent holds", () => {
  test.each([
    { width: 160, height: 40 },
    { width: 80, height: 24 },
  ])(
    "at $width x $height shows who holds it, offers no key the TUI cannot use, and refuses its resume",
    async (size) => {
      const setup = await startSession(heldBy(), size)

      await awaitPausedSession(setup)
      await showFocused(setup, "context")
      await frameShowing(setup, "agent:claude holds the debugger.")
      await pressLeader(setup)
      await press(setup, "d")
      await press(setup, "p")
      await frameShowing(setup, "agent:claude holds the debugger (last seen")

      const [notice, control, problem] = rowsOf(setup, "Effect Context · paused fiber")

      expect(notice).toStartWith("Paused on a defect")
      expect(notice).not.toContain("ctrl+x d p")
      expect(control).toStartWith("agent:claude holds the debugger.")
      expect(problem).toMatch(holderLine)
    },
  )

  for (const { agent, renewing } of [
    { agent: "a quiet agent", renewing: false },
    { agent: "an agent that keeps renewing", renewing: true },
  ]) {
    test(`a refused pause and a refused interrupt seconds apart name ${agent} once`, async () => {
      const setup = await startSession(heldBy({ renewing }), { width: 160, height: 40 })

      await awaitPausedSession(setup)
      await showFocused(setup, "fibers")
      await frameShowing(setup, "Fiber#14 (current)")
      await pressLeader(setup)
      await press(setup, "d")
      await press(setup, "p")
      await frameShowing(setup, "agent:claude holds the debugger (last seen")
      await letTimePass(Duration.millis(1600))
      await press(setup, "x")
      await letTimePass(Duration.millis(300))

      expect((await nextFrame(setup)).split("holds the debugger (last seen")).toHaveLength(2)
    })
  }

  test("ctrl+x d g blocks agents, which detaches the agent and says why its session ended", async () => {
    const setup = await startSession(heldBy(), { width: 160, height: 40 })

    await awaitPausedSession(setup)
    await showFocused(setup, "context")
    await frameShowing(
      setup,
      "agent:claude holds the debugger. Agent control on, set by tui:serve. Block with ctrl+x d g.",
    )
    await pressLeader(setup)
    await press(setup, "d")
    await press(setup, "g")
    await frameShowing(setup, "agent:claude's debug session ended")

    expect(rowsOf(setup, "Effect Context").slice(0, 2)).toEqual([
      "agent:claude's debug session ended because agent control was turned off. Attach with ctrl+x d a.",
      "Agent control off. Allow with ctrl+x d g.",
    ])
  })
})
