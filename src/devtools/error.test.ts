import { expect, test } from "bun:test"

import { renderedError } from "@efftui/testing/log-lines.ts"

import { ClientId } from "./domain.ts"
import { ClientNotConnected, ServerStartFailed } from "./error.ts"

test("a logged ClientNotConnected names the client", async () => {
  const line = await renderedError(ClientNotConnected.make({ clientId: ClientId.make(3) }))

  expect(line).toStartWith(
    String.raw`level=ERROR message=failed cause="DevToolsClients.ClientNotConnected: Client #3 is not connected. Select a connected client in the Clients pane\n`,
  )
})

test("a logged ServerStartFailed names the port", async () => {
  const line = await renderedError(ServerStartFailed.make({ port: 34_437, cause: new Error("in use") }))

  expect(line).toStartWith(
    String.raw`level=ERROR message=failed cause="DevToolsClients.ServerStartFailed: DevTools listener could not start on port 34437: in use\n`,
  )
})
