import * as Array from "effect/Array"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { SurfaceId, surfaceOrder } from "./surfaces.ts"
import type { ViewId } from "./views.ts"
import { CurrentViews, defaultViews, switchesViews, viewsOf, withView } from "./views.ts"

export const Pane = Schema.Literals(["main", "details"])

export type Pane = typeof Pane.Type

export const Overlay = Schema.Literals(["help", "attach", "themes"])

type Overlay = typeof Overlay.Type

const ModeStack = Schema.TupleWithRest(Schema.Tuple([Schema.Literal("base")]), [Overlay])

type ModeStack = typeof ModeStack.Type

export type Mode = ModeStack[number]

export type AppState = typeof AppState.Type

/** Where the user is: the section and the view each section shows, the focused pane, and the overlays open above them. */
export const AppState = Schema.Struct({
  focus: Pane,
  surface: SurfaceId,
  views: CurrentViews,
  modes: ModeStack,
})

export const initialState: AppState = { focus: "main", surface: "clients", views: defaultViews, modes: ["base"] }

export type Step = (state: AppState) => AppState

export const topMode = (state: Pick<AppState, "modes">): Mode => Array.lastNonEmpty(state.modes)

const cycle = <A>(items: Array.NonEmptyReadonlyArray<A>, current: A, offset: number): A =>
  Array.headNonEmpty(Array.rotate(items, -(items.indexOf(current) + offset)))

export const stepPane =
  (offset: 1 | -1): Step =>
  (state) => ({ ...state, focus: cycle(Pane.literals, state.focus, offset) })

export const showSurface =
  (surface: SurfaceId): Step =>
  (state) => ({ ...state, surface })

export const stepSurface =
  (offset: 1 | -1): Step =>
  (state) => ({ ...state, surface: cycle(surfaceOrder, state.surface, offset) })

/** Shows the next view of the current section, which changes nothing in a section with one view. */
export const stepView =
  (offset: 1 | -1): Step =>
  (state) =>
    Option.liftPredicate(state.surface, switchesViews).pipe(
      Option.flatMap((surface) =>
        withView(state.views, surface, cycle(viewsOf(surface), state.views[surface], offset)),
      ),
      Option.match({ onNone: () => state, onSome: (views) => ({ ...state, views }) }),
    )

/** Moves to `surface` and shows `view` there, or changes nothing when `surface` has no such view. */
export const showView =
  (shown: { readonly surface: SurfaceId; readonly view: ViewId }): Step =>
  (state) =>
    Option.match(withView(state.views, shown.surface, shown.view), {
      onNone: () => state,
      onSome: (views) => ({ ...state, surface: shown.surface, views }),
    })

/** Closes the overlay on top, or changes nothing when none is open. */
export const popMode: Step = (state) => {
  const [base, ...overlays] = state.modes

  return Array.match(overlays, {
    onEmpty: () => state,
    onNonEmpty: (open) => ({ ...state, modes: [base, ...Array.initNonEmpty(open)] }),
  })
}

export const toggleHelp: Step = (state) =>
  topMode(state) === "help" ? popMode(state) : { ...state, modes: [...state.modes, "help"] }

/** Opens `overlay` unless another one is open. */
export const openOverlay =
  (overlay: Overlay): Step =>
  (state) =>
    topMode(state) === "base" ? { ...state, modes: [...state.modes, overlay] } : state
