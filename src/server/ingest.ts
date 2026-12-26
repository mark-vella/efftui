import * as Cause from "effect/Cause"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type * as SocketServer from "effect/socket/SocketServer"

import { ServerStatus } from "@efftui/devtools/domain.ts"

import { IngestStatus } from "./Api.ts"

const decodeSystemError = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }))

const reasonOf = (code: string) =>
  Match.value(code).pipe(
    Match.when("EADDRINUSE", () => "AddressInUse" as const),
    Match.whenOr("EACCES", "EPERM", () => "PermissionDenied" as const),
    Match.orElse(() => "OpenFailed" as const),
  )

const failureReason = Function.flow(
  Cause.findErrorOption<SocketServer.SocketServerError>,
  Option.flatMap((error) => decodeSystemError(error.reason.cause)),
  Option.map((systemError) => reasonOf(systemError.code)),
  Option.getOrElse(() => "OpenFailed" as const),
)

export const ingestStatusOf: (status: ServerStatus) => IngestStatus = ServerStatus.$match({
  Stopped: () => IngestStatus.cases.Stopped.make({}),
  Starting: (starting) => IngestStatus.cases.Starting.make({ port: starting.port }),
  Listening: (listening) => IngestStatus.cases.Listening.make({ port: listening.port }),
  Failed: (failed) => IngestStatus.cases.Failed.make({ port: failed.port, reason: failureReason(failed.cause) }),
})
