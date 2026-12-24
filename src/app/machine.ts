import * as Array from "effect/Array"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { EventFrom } from "xstate"

import { setupEffect } from "@xstate/effect"

import { SurfaceId, surfaceOrder } from "./surfaces.ts"
import { CurrentViews, defaultViews, switchesViews, ViewId, viewsOf, withView } from "./views.ts"

export const Pane = Schema.Literals(["main", "details"])

export type Pane = typeof Pane.Type

const Overlay = Schema.Literals(["help", "attach", "themes"])

type Overlay = typeof Overlay.Type

const ModeStack = Schema.TupleWithRest(Schema.Tuple([Schema.Literal("base")]), [Overlay])

type ModeStack = typeof ModeStack.Type

export type Mode = ModeStack[number]

export const topMode = (modes: ModeStack): Mode => Array.lastNonEmpty(modes)

const atBase = (modes: ModeStack) => modes.length === 1

const pushMode = (modes: ModeStack, overlay: Overlay): ModeStack => [...modes, overlay]

const popMode = ([base, ...overlays]: ModeStack): ModeStack => [base, ...Array.dropRight(overlays, 1)]

const toggleHelp = (modes: ModeStack) => (topMode(modes) === "help" ? popMode(modes) : pushMode(modes, "help"))

const openFromBase = (modes: ModeStack, overlay: Overlay) => (atBase(modes) ? pushMode(modes, overlay) : modes)

const cycle = <A>(items: Array.NonEmptyReadonlyArray<A>, current: A, offset: number): A =>
  Array.headNonEmpty(Array.rotate(items, -(items.indexOf(current) + offset)))

const AppContext = Schema.Struct({
  focus: Pane,
  surface: SurfaceId,
  views: CurrentViews,
  modes: ModeStack,
})

type AppContext = typeof AppContext.Type

const routed = (surface: SurfaceId, views: CurrentViews) => ({ context: { surface, views } })

const stepPane = (context: AppContext, offset: number) => ({
  context: { focus: cycle(Pane.literals, context.focus, offset) },
})

const stepView = (context: AppContext, offset: number) =>
  Option.liftPredicate(context.surface, switchesViews).pipe(
    Option.flatMap((surface) =>
      withView(context.views, surface, cycle(viewsOf(surface), context.views[surface], offset)),
    ),
    Option.map((stepped) => routed(context.surface, stepped)),
    Option.getOrUndefined,
  )

const showView = (context: AppContext, surface: SurfaceId, view: ViewId) =>
  Option.match(withView(context.views, surface, view), {
    onNone: () => undefined,
    onSome: (views) => routed(surface, views),
  })

const NoPayload = Schema.Struct({})

export const appMachine = setupEffect({
  schemas: {
    context: AppContext,
    events: {
      "PANE.NEXT": NoPayload,
      "PANE.PREV": NoPayload,
      "SURFACE.NEXT": NoPayload,
      "SURFACE.PREV": NoPayload,
      "SURFACE.SELECT": Schema.Struct({ surface: SurfaceId }),
      "VIEW.SHOW": Schema.Struct({ surface: SurfaceId, view: ViewId }),
      "VIEW.NEXT": NoPayload,
      "VIEW.PREV": NoPayload,
      "HELP.TOGGLE": NoPayload,
      "ATTACH.OPEN": NoPayload,
      "THEMES.OPEN": NoPayload,
      "MODE.POP": NoPayload,
      QUIT: NoPayload,
    },
  },
}).createMachine({
  id: "app",
  context: { focus: "main", surface: "clients", views: defaultViews, modes: ["base"] },
  initial: "running",
  states: {
    running: {
      on: {
        "PANE.NEXT": ({ context }) => stepPane(context, 1),
        "PANE.PREV": ({ context }) => stepPane(context, -1),
        "SURFACE.NEXT": ({ context }) => routed(cycle(surfaceOrder, context.surface, 1), context.views),
        "SURFACE.PREV": ({ context }) => routed(cycle(surfaceOrder, context.surface, -1), context.views),
        "SURFACE.SELECT": ({ context, event }) => routed(event.surface, context.views),
        "VIEW.SHOW": ({ context, event }) => showView(context, event.surface, event.view),
        "VIEW.NEXT": ({ context }) => stepView(context, 1),
        "VIEW.PREV": ({ context }) => stepView(context, -1),
        "HELP.TOGGLE": ({ context }) => ({ context: { modes: toggleHelp(context.modes) } }),
        "ATTACH.OPEN": ({ context }) => ({ context: { modes: openFromBase(context.modes, "attach") } }),
        "THEMES.OPEN": ({ context }) => ({ context: { modes: openFromBase(context.modes, "themes") } }),
        "MODE.POP": ({ context }) =>
          atBase(context.modes) ? undefined : { context: { modes: popMode(context.modes) } },
        QUIT: { target: "exited" },
      },
    },
    exited: { type: "final" },
  },
})

export type AppEvent = EventFrom<typeof appMachine>
