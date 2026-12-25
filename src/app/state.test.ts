import { expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Function from "effect/Function"

import * as State from "./state.ts"
import { surfaceOrder } from "./surfaces.ts"
import { viewsOf } from "./views.ts"

type Step = (state: State.AppState) => State.AppState

const { initialState } = State

const trailAfter = <A>(steps: ReadonlyArray<Step>, read: (state: State.AppState) => A) =>
  Function.pipe(
    steps,
    Array.scan(initialState, (state, step) => step(state)),
    Array.map(read),
  )

const after = (...steps: ReadonlyArray<Step>) => Array.reduce(steps, initialState, (state, step) => step(state))

test("on Clients, tab cycles focus from main to details and back to main", () => {
  const trail = trailAfter([State.stepPane(1), State.stepPane(1), State.stepPane(-1)], (state) => state.focus)

  expect(trail).toEqual(["main", "details", "main", "details"])
})

test("next and previous walk all seven sections in order and wrap at both ends", () => {
  const forward = trailAfter(Array.replicate(State.stepSurface(1), 7), (state) => state.surface)
  const backward = trailAfter([State.stepSurface(-1)], (state) => state.surface)

  expect([forward, backward]).toEqual([
    ["clients", "tracer", "metrics", "context", "span-stack", "fibers", "breakpoints", "clients"],
    ["clients", "breakpoints"],
  ])
})

test("on every view, tab focuses the details region", () => {
  const shown = Array.flatMap(surfaceOrder, (surface) => Array.map(viewsOf(surface), (view) => ({ surface, view })))

  const focusAfterTab = Array.map(shown, (target) => {
    const { surface, views, focus } = after(State.showView(target), State.stepPane(1))

    return `${surface}.${views[surface]}: ${focus}`
  })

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
})

test("focused details stay focused from route to route, since every view has details", () => {
  const trail = trailAfter(
    [
      State.stepPane(1),
      State.stepSurface(1),
      State.showView({ surface: "tracer", view: "waterfall" }),
      State.stepSurface(1),
      State.stepSurface(1),
      State.stepSurface(-1),
    ],
    (state) => `${state.surface} ${state.focus}`,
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
})

test("an overlay opened and closed over the details keeps details focused", () => {
  const trail = trailAfter(
    [State.stepPane(1), State.openOverlay("themes"), State.popMode, State.toggleHelp, State.popMode],
    (state) => `${state.focus} ${state.modes.length}`,
  )

  expect(trail).toEqual(["main 1", "details 1", "details 2", "details 1", "details 2", "details 1"])
})

test("showing a view of another section moves there with that view, and an unknown pair changes nothing", () => {
  const unknown = after(State.showView({ surface: "metrics", view: "waterfall" }))
  const { surface, views } = after(State.showView({ surface: "tracer", view: "waterfall" }))

  expect(unknown).toBe(initialState)
  expect([surface, views.tracer, views.metrics]).toEqual(["tracer", "waterfall", "tree"])
})

test("help toggles onto the base mode, mode pop returns to base, and mode pop at base changes nothing", () => {
  const trail = trailAfter(
    [State.toggleHelp, State.toggleHelp, State.toggleHelp, State.popMode],
    (state) => state.modes,
  )

  expect(trail).toEqual([["base"], ["base", "help"], ["base"], ["base", "help"], ["base"]])
  expect(after(State.popMode)).toBe(initialState)
})

for (const overlay of ["attach", "themes"] as const) {
  test(`the ${overlay} dialog opens over the base mode only, and mode pop closes it`, () => {
    const open = State.openOverlay(overlay)
    const trail = trailAfter([open, State.popMode, State.toggleHelp, open], (state) => state.modes)

    expect(trail).toEqual([["base"], ["base", overlay], ["base"], ["base", "help"], ["base", "help"]])
  })
}

test("v on the Tracer steps through its views and wraps, and shift+v steps back", () => {
  const trail = trailAfter(
    [State.showSurface("tracer"), ...Array.replicate(State.stepView(1), 5), State.stepView(-1)],
    (state) => state.views.tracer,
  )

  expect(trail).toEqual(["tree", "tree", "operations", "heatmap", "waterfall", "flame", "tree", "flame"])
})

test("in a section with one view, v and shift+v change nothing", () => {
  expect(after(State.stepView(1), State.stepView(-1))).toBe(initialState)
})

test("each surface keeps its own view while another surface shows", () => {
  const trail = trailAfter(
    [State.showSurface("tracer"), State.stepView(1), State.stepSurface(1), State.stepSurface(-1)],
    (state) => [state.surface, state.views[state.surface]],
  )

  expect(trail).toEqual([
    ["clients", "list"],
    ["tracer", "tree"],
    ["tracer", "operations"],
    ["metrics", "tree"],
    ["tracer", "operations"],
  ])
})
