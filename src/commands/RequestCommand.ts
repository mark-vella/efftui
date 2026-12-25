import * as Effect from "effect/Effect"
import * as Command from "effect/ui/Command"

import { CommandRequest, CommandRequests } from "./CommandRequests.ts"

/** Hands a request to `CommandRequests`. A pane's requests arrive in the order it made them. */
export class RequestCommand extends Command.Service<RequestCommand>()("commands/RequestCommand", {
  args: { request: CommandRequest },
  mode: "queue",
}) {}

export const requestCommandLayer = RequestCommand.toLayer(
  CommandRequests.pipe(
    Effect.map((requests) => (args: { readonly request: CommandRequest }) => requests.request(args.request)),
  ),
)
