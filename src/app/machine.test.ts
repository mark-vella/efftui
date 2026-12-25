import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"

import { it } from "@efftui/testing/effect-test.ts"
import { createEffectActor, join, send, waitFor } from "@xstate/effect"
import type { EffectActor } from "@xstate/effect"

import { appMachine } from "./machine.ts"
import type { AppEvent } from "./machine.ts"
import { surfaceOrder } from "./surfaces.ts"
import { viewsOf } from "./views.ts"

type AppActor = EffectActor<typeof appMachine>

type AppSnapshot = ReturnType<AppActor["getSnapshot"]>

const startApp = Effect.gen(function* () {
  const actor = yield* createEffectActor(appMachine)

  return yield* waitFor(actor, (snapshot) => snapshot.matches("running")).pipe(Effect.as(actor))
})

const settle = Effect.fnUntraced(function* (actor: AppActor, event: AppEvent) {
  const before = actor.getSnapshot()

  yield* send(actor, event)

  return yield* waitFor(actor, (snapshot) => snapshot !== before)
})

const trailAfter = Effect.fnUntraced(function* <A>(
  actor: AppActor,
  events: ReadonlyArray<AppEvent>,
  read: (snapshot: AppSnapshot) => A,
) {
  const initial = read(actor.getSnapshot())
  const settled = yield* Effect.forEach(events, (event) => settle(actor, event), { concurrency: 1 })

  return [initial, ...settled.map(read)]
})

describe("app machine", () => {
  it.effect("on Clients, tab cycles focus from main to details and back to main", () =>
    Effect.gen(function* () {
      const actor = yield* startApp

      const focusTrail = yield* trailAfter(
        actor,
        [{ type: "PANE.NEXT" }, { type: "PANE.NEXT" }, { type: "PANE.PREV" }],
        (snapshot) => snapshot.context.focus,
      )

      expect(focusTrail).toEqual(["main", "details", "main", "details"])
    }),
  )

  it.effect("next and previous walk all seven sections in order and wrap at both ends", () =>
    Effect.gen(function* () {
      const actor = yield* startApp

      const forward = yield* trailAfter(
        actor,
        Array.replicate({ type: "SURFACE.NEXT" } as const, 7),
        (snapshot) => snapshot.context.surface,
      )

      const backward = yield* trailAfter(actor, [{ type: "SURFACE.PREV" }], (snapshot) => snapshot.context.surface)

      expect([forward, backward]).toEqual([
        ["clients", "tracer", "metrics", "context", "span-stack", "fibers", "breakpoints", "clients"],
        ["clients", "breakpoints"],
      ])
    }),
  )

  it.effect("on every view, tab focuses the details region", () =>
    Effect.gen(function* () {
      const shown = Array.flatMap(surfaceOrder, (surface) => Array.map(viewsOf(surface), (view) => ({ surface, view })))

      const focusAfterTab = yield* Effect.forEach(
        shown,
        ({ surface, view }) =>
          Effect.gen(function* () {
            const actor = yield* startApp

            yield* send(actor, { type: "VIEW.SHOW", surface, view })
            yield* send(actor, { type: "PANE.NEXT" })
            yield* send(actor, { type: "HELP.TOGGLE" })

            const settled = yield* waitFor(actor, (snapshot) => snapshot.context.modes.length === 2)

            return `${surface}.${view}: ${settled.context.focus}`
          }).pipe(Effect.scoped),
        { concurrency: 1 },
      )

      expect(focusAfterTab).toEqual([
        "clients.list: details",
        "tracer.tree: details",
        "tracer.operations: details",
        "tracer.heatmap: details",
        "tracer.waterfall: details",
        "tracer.flame: details",
        "metrics.tree: details",
        "metrics.charts: details",
        "context.tree: details",
        "span-stack.list: details",
        "fibers.tree: details",
        "breakpoints.list: details",
      ])
    }),
  )

  it.effect("focused details stay focused from route to route, since every view has details", () =>
    Effect.gen(function* () {
      const actor = yield* startApp

      const trail = yield* trailAfter(
        actor,
        [
          { type: "PANE.NEXT" },
          { type: "SURFACE.NEXT" },
          { type: "VIEW.SHOW", surface: "tracer", view: "waterfall" },
          { type: "SURFACE.NEXT" },
          { type: "SURFACE.NEXT" },
          { type: "SURFACE.PREV" },
        ],
        ({ context }) => `${context.surface} ${context.focus}`,
      )

      expect(trail).toEqual([
        "clients main",
        "clients details",
        "tracer details",
        "tracer details",
        "metrics details",
        "context details",
        "metrics details",
      ])
    }),
  )

  it.effect("an overlay opened and closed over the details keeps details focused", () =>
    Effect.gen(function* () {
      const actor = yield* startApp

      const trail = yield* trailAfter(
        actor,
        [
          { type: "PANE.NEXT" },
          { type: "THEMES.OPEN" },
          { type: "MODE.POP" },
          { type: "HELP.TOGGLE" },
          { type: "MODE.POP" },
        ],
        ({ context }) => `${context.focus} ${context.modes.length}`,
      )

      expect(trail).toEqual(["main 1", "details 1", "details 2", "details 1", "details 2", "details 1"])
    }),
  )

  it.effect("showing a view of another section moves there with that view, and an unknown pair changes nothing", () =>
    Effect.gen(function* () {
      const actor = yield* startApp

      yield* send(actor, { type: "VIEW.SHOW", surface: "metrics", view: "waterfall" })

      const shown = yield* settle(actor, { type: "VIEW.SHOW", surface: "tracer", view: "waterfall" })

      expect([shown.context.surface, shown.context.views.tracer, shown.context.views.metrics]).toEqual([
        "tracer",
        "waterfall",
        "tree",
      ])
    }),
  )

  it.effect("help toggles onto the base mode and mode pop returns to base", () =>
    Effect.gen(function* () {
      const actor = yield* startApp

      const modeTrail = yield* trailAfter(
        actor,
        [{ type: "HELP.TOGGLE" }, { type: "HELP.TOGGLE" }, { type: "HELP.TOGGLE" }, { type: "MODE.POP" }],
        (snapshot) => snapshot.context.modes,
      )

      expect(modeTrail).toEqual([["base"], ["base", "help"], ["base"], ["base", "help"], ["base"]])
    }),
  )

  it.effect("the attach prompt opens over the base mode only and mode pop closes it", () =>
    Effect.gen(function* () {
      const actor = yield* startApp

      const modeTrail = yield* trailAfter(
        actor,
        [{ type: "ATTACH.OPEN" }, { type: "MODE.POP" }, { type: "HELP.TOGGLE" }, { type: "ATTACH.OPEN" }],
        (snapshot) => snapshot.context.modes,
      )

      expect(modeTrail).toEqual([["base"], ["base", "attach"], ["base"], ["base", "help"], ["base", "help"]])
    }),
  )

  it.effect("the theme picker opens over the base mode only and mode pop closes it", () =>
    Effect.gen(function* () {
      const actor = yield* startApp

      const modeTrail = yield* trailAfter(
        actor,
        [{ type: "THEMES.OPEN" }, { type: "MODE.POP" }, { type: "HELP.TOGGLE" }, { type: "THEMES.OPEN" }],
        (snapshot) => snapshot.context.modes,
      )

      expect(modeTrail).toEqual([["base"], ["base", "themes"], ["base"], ["base", "help"], ["base", "help"]])
    }),
  )

  it.effect("mode pop at base publishes no snapshot, so the next change is the help toggle", () =>
    Effect.gen(function* () {
      const actor = yield* startApp

      yield* send(actor, { type: "MODE.POP" })
      yield* send(actor, { type: "MODE.POP" })

      const opened = yield* settle(actor, { type: "HELP.TOGGLE" })

      expect(opened.context.modes).toEqual(["base", "help"])
    }),
  )

  it.effect("quit reaches the final state and join resolves", () =>
    Effect.gen(function* () {
      const actor = yield* startApp

      yield* send(actor, { type: "QUIT" })
      // @xstate/effect types the failure of `join` as unknown; the next step makes it a defect.
      yield* join(actor).pipe(Effect.orDie)

      expect(actor.getSnapshot().value).toBe("exited")
    }),
  )

  it.effect("v on the Tracer steps through its views and wraps, and shift+v steps back", () =>
    Effect.gen(function* () {
      const actor = yield* startApp

      yield* settle(actor, { type: "SURFACE.SELECT", surface: "tracer" })

      const viewTrail = yield* trailAfter(
        actor,
        [...Array.replicate({ type: "VIEW.NEXT" } as const, 5), { type: "VIEW.PREV" }],
        (snapshot) => snapshot.context.views.tracer,
      )

      expect(viewTrail).toEqual(["tree", "operations", "heatmap", "waterfall", "flame", "tree", "flame"])
    }),
  )

  it.effect(
    "a surface with one view publishes no snapshot for v or shift+v, so the next change is the surface step",
    () =>
      Effect.gen(function* () {
        const actor = yield* startApp

        yield* send(actor, { type: "VIEW.NEXT" })
        yield* send(actor, { type: "VIEW.PREV" })

        const next = yield* settle(actor, { type: "SURFACE.NEXT" })

        expect([next.context.surface, next.context.views.clients]).toEqual(["tracer", "list"])
      }),
  )

  it.effect("each surface keeps its own view while another surface shows", () =>
    Effect.gen(function* () {
      const actor = yield* startApp

      const shownTrail = yield* trailAfter(
        actor,
        [
          { type: "SURFACE.SELECT", surface: "tracer" },
          { type: "VIEW.NEXT" },
          { type: "SURFACE.NEXT" },
          { type: "SURFACE.PREV" },
        ],
        ({ context }) => [context.surface, context.views[context.surface]],
      )

      expect(shownTrail).toEqual([
        ["clients", "list"],
        ["tracer", "tree"],
        ["tracer", "operations"],
        ["metrics", "tree"],
        ["tracer", "operations"],
      ])
    }),
  )
})
