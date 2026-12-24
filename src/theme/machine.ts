import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { EventFrom } from "xstate"

import { CommandRequest, CommandRequests } from "@efftui/commands/CommandRequests.ts"
import { createEffectLogic, setupEffect } from "@xstate/effect"

import { ThemeState } from "./ThemeState.ts"
import { defaultThemeId, ThemeId } from "./catalog.ts"
import { filtering, moving, opening, Picking, shownTheme, ThemeEntry } from "./picker.ts"

const initialTheme = createEffectLogic(ThemeState.useSync(({ initial }) => initial))

const NoPayload = Schema.Struct({})

const Listed = Schema.Struct({ entries: Schema.Array(ThemeEntry) })

const ThemeContext = Schema.Struct({ selected: ThemeId, picking: Schema.Option(Picking) })

type ThemeContext = typeof ThemeContext.Type

const whilePicking = (context: ThemeContext, next: (picking: Picking) => Picking) =>
  Option.match(context.picking, {
    onNone: () => undefined,
    onSome: (picking) => ({ context: { picking: Option.some(next(picking)) } }),
  })

const closing = (context: ThemeContext, selected: ThemeId) =>
  Option.isNone(context.picking) ? undefined : { context: { selected, picking: Option.none() } }

const kept = (context: ThemeContext) => shownTheme(context.selected, context.picking)

/**
 * Owns the committed theme and the open picker. `shownTheme` derives the theme to paint from both. It starts on the
 * theme `ThemeState` read, and asks `CommandRequests` to save each theme the picker keeps in place of the committed one.
 * The filter and the moves carry the entries the picker lists, as they change while it is open.
 */
export const themeMachine = setupEffect({
  schemas: {
    context: ThemeContext,
    events: {
      "PICKER.OPEN": NoPayload,
      "PICKER.FILTER": Schema.Struct({ query: Schema.String, ...Listed.fields }),
      "PICKER.NEXT": Listed,
      "PICKER.PREV": Listed,
      "PICKER.SUBMIT": NoPayload,
      "PICKER.CANCEL": NoPayload,
    },
  },
  actions: {
    requestSave: ({ context }) =>
      CommandRequests.use((requests) =>
        requests.request(CommandRequest.cases.SaveTheme.make({ theme: kept(context) })),
      ),
  },
  actors: { initialTheme },
}).createMachine({
  id: "theme",
  context: { selected: defaultThemeId, picking: Option.none() },
  initial: "loading",
  states: {
    loading: {
      invoke: {
        src: "initialTheme",
        onDone: ({ event }) => ({ target: "ready", context: { selected: event.output } }),
      },
    },
    ready: {
      on: {
        "PICKER.OPEN": ({ context }) => ({ context: { picking: Option.some(opening(context.selected)) } }),
        "PICKER.FILTER": ({ context, event }) =>
          whilePicking(context, () => filtering(event.entries, context.selected, event.query)),
        "PICKER.NEXT": ({ context, event }) => whilePicking(context, moving(event.entries, 1)),
        "PICKER.PREV": ({ context, event }) => whilePicking(context, moving(event.entries, -1)),
        "PICKER.SUBMIT": (args, enq) => {
          const theme = kept(args.context)
          const submitted = closing(args.context, theme)

          if (submitted !== undefined && theme !== args.context.selected) {
            enq(args.actions.requestSave, args)
          }

          return submitted
        },
        "PICKER.CANCEL": ({ context }) => closing(context, context.selected),
      },
    },
  },
})

export type ThemeEvent = EventFrom<typeof themeMachine>
