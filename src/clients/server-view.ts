import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type * as SocketServer from "effect/socket/SocketServer"

import { ServerStatus } from "@efftui/devtools/domain.ts"
import { serverFailureReason } from "@efftui/devtools/error.ts"

export type ServerView = typeof ServerView.Type

export const ServerView = Schema.TaggedUnion({
  Initializing: {},
  Stopped: {},
  Starting: { port: Schema.Int },
  Listening: { port: Schema.Int },
  Failed: { port: Schema.Int, reason: Schema.String },
})

const failureReason = (cause: Cause.Cause<SocketServer.SocketServerError>) =>
  Cause.findErrorOption(cause).pipe(
    Option.map(serverFailureReason),
    Option.orElse(() =>
      cause.pipe(
        Cause.prettyErrors,
        Array.head,
        Option.map((error) => error.message),
      ),
    ),
    Option.getOrElse(() => "No failure details were reported."),
  )

export const toServerView: (status: ServerStatus) => ServerView = ServerStatus.$match({
  Stopped: () => ServerView.cases.Stopped.make({}),
  Starting: (server) => ServerView.cases.Starting.make({ port: server.port }),
  Listening: (server) => ServerView.cases.Listening.make({ port: server.port }),
  Failed: (server) => ServerView.cases.Failed.make({ port: server.port, reason: failureReason(server.cause) }),
})
