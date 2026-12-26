import { expect } from "bun:test"
import * as Effect from "effect/Effect"

import { it } from "@efftui/testing/effect-test.ts"
import { renderedError } from "@efftui/testing/log-lines.ts"

import { ClientId } from "./domain.ts"
import { ClientNotConnected, ServerStartFailed } from "./error.ts"

it.effect("a logged ClientNotConnected names the client", () =>
  Effect.gen(function* () {
    const line = yield* Effect.promise(() => renderedError(ClientNotConnected.make({ clientId: ClientId.make(3) })))

    expect(line).toStartWith(
      String.raw`level=ERROR message=failed cause="DevToolsClients.ClientNotConnected: Client #3 is not connected. Select a connected client in the Clients pane\n`,
    )
  }),
)

it.effect("a logged ServerStartFailed names the port", () =>
  Effect.gen(function* () {
    const line = yield* Effect.promise(() =>
      renderedError(ServerStartFailed.make({ port: 34_437, cause: new Error("in use") })),
    )

    expect(line).toStartWith(
      String.raw`level=ERROR message=failed cause="DevToolsClients.ServerStartFailed: DevTools listener could not start on port 34437: in use\n`,
    )
  }),
)
