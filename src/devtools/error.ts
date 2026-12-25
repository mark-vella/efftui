import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import * as SocketServer from "effect/socket/SocketServer"

import { ClientId } from "./domain.ts"

const isSocketServerError = Schema.is(Schema.instanceOf(SocketServer.SocketServerError))

const decodeSystemError = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }))

export const serverFailureReason = (cause: unknown): string => {
  const detail = isSocketServerError(cause) ? cause.reason.cause : cause

  return decodeSystemError(detail).pipe(
    Option.map((systemError) =>
      Match.value(systemError.code).pipe(
        Match.when("EADDRINUSE", () => "The port is already in use. Free it before starting the listener again."),
        Match.whenOr(
          "EACCES",
          "EPERM",
          () => "Permission to open the port was denied. Use a port your account can open.",
        ),
        Match.orElse(() => (Predicate.isError(detail) ? detail.message : "No failure details were reported.")),
      ),
    ),
    Option.getOrElse(() => (Predicate.isError(detail) ? detail.message : "No failure details were reported.")),
  )
}

export class ClientNotConnected extends Schema.TaggedError<ClientNotConnected, { readonly brand: unique symbol }>()(
  "DevToolsClients.ClientNotConnected",
  {
    clientId: ClientId,
  },
) {
  override get message() {
    return `Client #${this.clientId} is not connected. Select a connected client in the Clients pane`
  }
}

export class ServerStartFailed extends Schema.TaggedError<ServerStartFailed, { readonly brand: unique symbol }>()(
  "DevToolsClients.ServerStartFailed",
  {
    port: Schema.Int,
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `DevTools listener could not start on port ${this.port}: ${serverFailureReason(this.cause)}`
  }
}
