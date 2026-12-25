import * as Cause from "effect/Cause"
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

const failureReason = (cause: Cause.Cause<SocketServer.SocketServerError>) =>
  cause.pipe(
    Cause.findErrorOption,
    Option.flatMap((error) => decodeSystemError(error.reason.cause)),
    Option.match({
      onNone: () => "OpenFailed" as const,
      onSome: (systemError) => reasonOf(systemError.code),
    }),
  )

export const ingestStatusOf = ServerStatus.$match({
  Stopped: (): IngestStatus => IngestStatus.cases.Stopped.make({}),
  Starting: (starting): IngestStatus => IngestStatus.cases.Starting.make({ port: starting.port }),
  Listening: (listening): IngestStatus => IngestStatus.cases.Listening.make({ port: listening.port }),
  Failed: (failed): IngestStatus =>
    IngestStatus.cases.Failed.make({ port: failed.port, reason: failureReason(failed.cause) }),
})
