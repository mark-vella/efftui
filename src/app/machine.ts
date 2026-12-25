import * as Schema from "effect/Schema"
import type { EventFrom } from "xstate"

import { setupEffect } from "@xstate/effect"

import * as State from "./state.ts"
import { SurfaceId } from "./surfaces.ts"
import { ViewId } from "./views.ts"

const NoPayload = Schema.Struct({})

const stepped = (step: (state: State.AppState) => State.AppState) => (args: { readonly context: State.AppState }) => {
  const next = step(args.context)

  return next === args.context ? undefined : { context: next }
}

export const appMachine = setupEffect({
  schemas: {
    context: State.AppState,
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
  context: State.initialState,
  initial: "running",
  states: {
    running: {
      on: {
        "PANE.NEXT": stepped(State.stepPane(1)),
        "PANE.PREV": stepped(State.stepPane(-1)),
        "SURFACE.NEXT": stepped(State.stepSurface(1)),
        "SURFACE.PREV": stepped(State.stepSurface(-1)),
        "SURFACE.SELECT": ({ context, event }) => ({ context: State.showSurface(event.surface)(context) }),
        "VIEW.SHOW": ({ context, event }) => stepped(State.showView(event))({ context }),
        "VIEW.NEXT": stepped(State.stepView(1)),
        "VIEW.PREV": stepped(State.stepView(-1)),
        "HELP.TOGGLE": stepped(State.toggleHelp),
        "ATTACH.OPEN": ({ context }) => ({ context: State.openOverlay("attach")(context) }),
        "THEMES.OPEN": ({ context }) => ({ context: State.openOverlay("themes")(context) }),
        "MODE.POP": stepped(State.popMode),
        QUIT: { target: "exited" },
      },
    },
    exited: { type: "final" },
  },
})

export type AppEvent = EventFrom<typeof appMachine>
