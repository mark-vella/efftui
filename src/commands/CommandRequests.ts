import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import type * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"

import { isSessionRequestFailed } from "@efftui/session/error.ts"
import { ThemeId } from "@efftui/theme/catalog.ts"

import { Selected } from "./selection.ts"

export type CommandRequest = typeof CommandRequest.Type

/**
 * A command for the commands machine. Copy and reveal carry what the pane that owns the selection had under its
 * cursor. Export acts on the whole session. SaveTheme keeps the theme chosen in the picker for the next run.
 */
export const CommandRequest = Schema.TaggedUnion({
  Copy: { selected: Schema.Option(Selected) },
  Reveal: { selected: Schema.Option(Selected) },
  Export: {},
  SaveTheme: { theme: ThemeId },
  Failed: { text: Schema.String },
})

/**
 * Carries commands to the commands machine, oldest first, and a command made while another runs waits its turn. A
 * pane's copy and reveal arrive in the order that pane handled them, after the cursor moves before them. Commands from
 * different machines, such as a copy and an export pressed in one burst, arrive in the order those machines got to
 * them, so they can interleave. `next` waits for the oldest one.
 */
export class CommandRequests extends Context.Service<
  CommandRequests,
  {
    readonly request: (request: CommandRequest) => Effect.Effect<void>
    readonly next: Effect.Effect<CommandRequest>
  }
>()("@markvella/efftui/commands/CommandRequests") {}

export const commandRequestsLayer = Layer.effect(
  CommandRequests,
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<CommandRequest>()

    return CommandRequests.of({
      request: Effect.fn("CommandRequests.request")((request: CommandRequest) =>
        Queue.offer(queue, request).pipe(Effect.asVoid),
      ),
      next: Queue.take(queue),
    })
  }),
)

const NoPayload = Schema.Struct({})

/** The copy and reveal events of a pane's machine. */
export const selectionEvents = { "VALUE.COPY": NoPayload, "LOCATION.REVEAL": NoPayload }

/**
 * The Effect actions a pane's machine declares to answer its copy and reveal events with what `selected` finds under
 * the cursor of the context it has when it handles them.
 */
export const selectionActions = <PaneContext>(selected: (context: PaneContext) => Option.Option<Selected>) => {
  const requesting =
    (request: (maybeSelected: Option.Option<Selected>) => CommandRequest) =>
    (args: { readonly context: PaneContext }) =>
      CommandRequests.use((requests) => requests.request(request(selected(args.context))))

  return {
    requestCopy: requesting((maybeSelected) => CommandRequest.cases.Copy.make({ selected: maybeSelected })),
    requestReveal: requesting((maybeSelected) => CommandRequest.cases.Reveal.make({ selected: maybeSelected })),
  }
}

/** Reports a failed session operation through the same notice as other commands, preserving its typed failure. */
export const reportSessionFailure = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((error) =>
      isSessionRequestFailed(error)
        ? Effect.logWarning("Session request failed", error).pipe(
            Effect.andThen(
              CommandRequests.use((requests) =>
                requests.request(CommandRequest.cases.Failed.make({ text: error.message })),
              ),
            ),
          )
        : Effect.void,
    ),
  )
