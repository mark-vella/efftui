import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Stream from "effect/Stream"
import * as Struct from "effect/Struct"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"

import { DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ServerStatus } from "@efftui/devtools/domain.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import { Api, IngestStatus, SessionNotReady } from "@efftui/server/Api.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { clientsPage, pollingView, sessionInfo } from "@efftui/server/views.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { isWithin } from "@efftui/session/path.ts"

const currentOf = <A>(changes: Stream.Stream<A>, initial: A) =>
  changes.pipe(Stream.runHead, Effect.map(Option.getOrElse(() => initial)))

export const SessionHandlers = HttpApiBuilder.group(
  Api,
  "session",
  Effect.fn(function* (handlers) {
    const endpoint = yield* SessionEndpoint
    const clients = yield* DevToolsClients
    const poller = yield* MetricsPoller
    const authority = yield* DebugAuthority
    const writes = yield* SessionWrites
    const path = yield* Path.Path

    const info = currentOf(clients.status, ServerStatus.Stopped()).pipe(
      Effect.map((status) => sessionInfo({ endpoint, status })),
    )

    const page = currentOf(clients.clients, { clients: [], active: Option.none() }).pipe(Effect.map(clientsPage))

    const polling = Effect.all(
      { polled: poller.current, interval: currentOf(poller.pollInterval, Duration.zero) },
      { concurrency: 1 },
    ).pipe(Effect.map(({ polled, interval }) => pollingView({ status: polled.status, interval })))

    return handlers
      .handle("info", () =>
        info.pipe(
          Effect.filterOrFail(
            (current) => IngestStatus.guards.Listening(current.ingestStatus),
            (current) => SessionNotReady.make({ info: current }),
          ),
        ),
      )
      .handle("session", ({ query }) =>
        Effect.all(
          { info, clients: page, polling, debugger: authority.status, writes: writes.current },
          { concurrency: 1 },
        ).pipe(
          Effect.map((view) =>
            query.cwd === undefined
              ? view
              : Struct.assign(view, {
                  cwdMatch: isWithin({ path, sessionCwd: endpoint.cwd, directory: query.cwd }),
                }),
          ),
        ),
      )
      .handle("clients", () => page)
  }),
)
