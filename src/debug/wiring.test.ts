import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import * as TestHost from "effect/ui/testing/TestHost"

import type { SurfaceId } from "@efftui/app/surfaces.ts"
import * as CommandRequests from "@efftui/commands/CommandRequests.ts"
import { appConfigTestLayer } from "@efftui/testing/app-layer.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import * as DebugPanes from "@efftui/testing/debug-panes.ts"
import * as DebugSessions from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { DebugSessionModel } from "./DebugSession.ts"
import { attachDraftAtom } from "./atoms.ts"
import { PanelModel } from "./panel.ts"
import type { PanelModel as Panel } from "./panel.ts"
import { sessionView, SessionView } from "./session.ts"
import { DebugSection, DebugSectionEvents } from "./wiring.ts"

const it = testEffect(
  Layer.mergeAll(
    CommandRequests.commandRequestsLayer,
    TestComponent.componentHost,
    appConfigTestLayer(),
    Logger.layer([]),
  ),
)

const mountSection = (surface: SurfaceId) => TestHost.mount(DebugSection, { surface, focus: "main" })

type MountedSection = Effect.Success<ReturnType<typeof mountSection>>

const panes = ["ContextPane", "SpanStackPane", "FibersPane", "BreakpointsPane"] as const

const paneModel = (section: MountedSection, pane: (typeof panes)[number]) =>
  DebugPanes.modelBelow({ root: section, path: `${pane}[]`, model: PanelModel })

/** The section once every pane has done what it had to. */
const reachPanes = (section: MountedSection, reached: (panels: ReadonlyArray<Panel>) => boolean) =>
  TestComponent.reach({ model: () => Array.getSomes(Array.map(panes, (pane) => paneModel(section, pane))) }, reached)

const allCaptured = (panels: ReadonlyArray<Panel>) =>
  panels.length === panes.length && Array.every(panels, (panel) => panel.stage === "captured")

/** The session the section last told its parent about. */
const lastTold = (section: MountedSection) => Option.getOrThrow(Array.last(section.emitted))

const crash = Effect.fnUntraced(function* (section: MountedSection, pane: (typeof panes)[number]) {
  const instance = Array.findFirst(section.log(), (entry) =>
    Match.value(entry).pipe(
      Match.tag("Mounted", (mounted) =>
        mounted.path === `${section.path}/${pane}[]` ? Option.some(mounted.instance) : Option.none(),
      ),
      Match.orElse(() => Option.none()),
    ),
  ).pipe(
    Option.flatMap((id) => Option.fromUndefinedOr(section.instance(id))),
    Option.getOrThrow,
  )

  yield* instance.dispatch({})
})

const lastRequest = CommandRequests.CommandRequest.cases.Reveal.make({ selected: Option.none() })

const requestsMade = Effect.gen(function* () {
  const requests = yield* CommandRequests.CommandRequests

  yield* requests.request(lastRequest)

  const made = yield* Stream.fromEffectRepeat(requests.next).pipe(
    Stream.takeWhile((request) => !CommandRequests.CommandRequest.guards.Reveal(request)),
    Stream.runCollect,
  )

  return made.length
})

describe("the Debug section", () => {
  it.effect("every pane reads the pause while another surface shows", () =>
    Effect.gen(function* () {
      const section = yield* mountSection("clients")
      const panels = yield* reachPanes(section, allCaptured)

      expect(Array.map(panels, (panel) => panel.tree.roots.length > 0)).toEqual([true, true, true, true])
    }).pipe(Effect.provide(DebugSessions.attachedTo(DebugSessions.checkoutSession))),
  )

  for (const { surface, cursors } of [
    { surface: "context", cursors: [1, 0, 1, 0] },
    { surface: "span-stack", cursors: [0, 1, 1, 0] },
    { surface: "fibers", cursors: [0, 0, 2, 0] },
    { surface: "breakpoints", cursors: [0, 0, 1, 1] },
    { surface: "clients", cursors: [0, 0, 1, 0] },
  ] as const) {
    it.effect(`keys reach only the pane of the ${surface} surface`, () =>
      Effect.gen(function* () {
        const section = yield* mountSection(surface)

        yield* reachPanes(section, allCaptured)
        yield* TestComponent.press("tree.down", "selection.copy")
        const panels = yield* reachPanes(section, allCaptured)
        const made = yield* requestsMade

        expect(Array.map(panels, (panel) => panel.tree.cursor)).toEqual([...cursors])
        expect(made).toBe(surface === "clients" ? 0 : 1)
      }).pipe(Effect.provide(DebugSessions.attachedTo(DebugSessions.checkoutSession))),
    )
  }

  it.effect("a pane that comes to the front answers keys, and the one it replaces stops", () =>
    Effect.gen(function* () {
      const section = yield* mountSection("context")

      yield* reachPanes(section, allCaptured)
      yield* TestComponent.press("tree.down")
      section.setProps({ surface: "breakpoints", focus: "main" })
      yield* TestComponent.press("tree.down")
      const panels = yield* reachPanes(section, allCaptured)

      expect(Array.map(panels, (panel) => panel.tree.cursor)).toEqual([1, 0, 1, 1])
    }).pipe(Effect.provide(DebugSessions.attachedTo(DebugSessions.checkoutSession))),
  )

  it.effect(
    "the section tells its parent the session's latest view after each command, and after two in one read",
    () =>
      Effect.gen(function* () {
        const section = yield* mountSection("context")

        const session = {
          model: () =>
            DebugPanes.modelBelow({ root: section, path: "DebugSession[%provider]", model: DebugSessionModel }).pipe(
              Option.getOrUndefined,
            ),
        }

        yield* TestComponent.reach(session, () => true)
        yield* DebugPanes.submitAttach(DebugSessions.checkoutUrl.href)
        const attached = yield* TestComponent.reach(session, (shown) => SessionView.guards.Attached(sessionView(shown)))
        const afterAttach = lastTold(section)
        yield* TestComponent.press("debug.detach")
        yield* TestComponent.reach(session, (shown) => SessionView.guards.Detached(sessionView(shown)))
        const afterDetach = lastTold(section)
        yield* DebugPanes.submitAttach(DebugSessions.checkoutUrl.href)
        yield* TestComponent.press("debug.detach")
        const cancelled = yield* TestComponent.reach(session, (shown) => shown.phase === "ready")
        const afterBoth = lastTold(section)

        expect(afterAttach).toEqual(DebugSectionEvents.ChangedSession({ view: sessionView(attached), claims: [] }))
        expect(afterDetach.view).toEqual(SessionView.cases.Detached.make({ agentEnded: Option.none() }))
        expect(afterBoth.view).toEqual(sessionView(cancelled))
      }).pipe(Effect.provide(DebugSessions.debugOver(DebugSessions.checkoutSession))),
  )

  it.effect("the attach dialog opens on the last address submitted, within the key press that opens it", () =>
    Effect.gen(function* () {
      const section = yield* mountSection("context")
      const draft = AtomRegistry.AtomRegistry.use((registry) => Effect.sync(() => registry.get(attachDraftAtom)))

      yield* reachPanes(section, () => true)
      yield* DebugPanes.submitAttach("ws://127.0.0.1:1/submitted")
      yield* DebugPanes.typeAttachDraft("ws://abandoned")
      yield* TestComponent.press("debug.attach")
      const opened = yield* draft

      expect(opened).toBe("ws://127.0.0.1:1/submitted")
    }).pipe(Effect.provide(DebugSessions.debugOver(DebugSessions.checkoutSession))),
  )

  it.effect("a pane that crashes says so in its place, and the other panes keep working", () =>
    Effect.gen(function* () {
      const section = yield* mountSection("context")

      yield* reachPanes(section, allCaptured)
      yield* crash(section, "ContextPane")
      yield* TestHost.settle
      const crashed = section.text()

      section.setProps({ surface: "fibers", focus: "main" })
      yield* TestHost.settle
      const fibers = section.text()

      expect(crashed).toContain("This pane crashed. Restart efftui to get it back.")
      expect(fibers).toContain("Paused on a defect")
      expect(fibers).not.toContain("This pane crashed")
    }).pipe(Effect.provide(DebugSessions.attachedTo(DebugSessions.checkoutSession))),
  )
})
