import * as Effect from "effect/Effect"
import * as Command from "effect/cli/Command"
import * as Flag from "effect/cli/Flag"

import { cliServices, sessionFlags } from "@efftui/cli/commands.ts"

export const eventsCommand = Command.make(
  "events",
  {
    ...sessionFlags,
    topics: Flag.String("topics").pipe(
      Flag.withDescription(
        "Follow only these comma-separated topics: clients, metrics, polling, debugger, spans, ingest",
      ),
      Flag.optional,
    ),
  },
  ({ topics, ...target }) =>
    Effect.promise(() => import("./follow.ts")).pipe(Effect.flatMap(({ printEvents }) => printEvents(target, topics))),
).pipe(
  Command.withDescription("Print the session's events as JSON lines, reconnecting until interrupted"),
  Command.provide(cliServices),
)
