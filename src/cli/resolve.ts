import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Redacted from "effect/Redacted"
import * as HttpApiClient from "effect/http-api/HttpApiClient"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as HttpClientRequest from "effect/http/HttpClientRequest"

import { stateDirectory } from "@efftui/app/state-directory.ts"
import { SessionConfig } from "@efftui/config/SessionConfig.ts"
import { Api, Authorization } from "@efftui/server/Api.ts"
import { Username } from "@efftui/server/auth.ts"
import { ensureSession, liveSession, warnOnOtherVersion } from "@efftui/server/ensure.ts"
import type { LiveSession } from "@efftui/server/ensure.ts"
import { probeSession, readSessionRecord, SessionProbe } from "@efftui/server/record.ts"
import type { SessionRecord } from "@efftui/server/record.ts"
import { isWithin } from "@efftui/session/path.ts"

import { NoSession, SessionNotAdopted } from "./errors.ts"

/**
 * Which session a command addresses. `session` names a port and adopts its session; otherwise `port`, or the configured
 * `server.port`, names it and `adopt` allows writes to a session started in another directory.
 */
export type SessionTarget = {
  readonly port: Option.Option<number>
  readonly session: Option.Option<number>
  readonly adopt: boolean
}

export type Access = "read" | "write"

export const recordFile = Effect.fnUntraced(function* (port: number) {
  const path = yield* Path.Path
  const directory = yield* stateDirectory(path, "sessions")

  return path.join(directory, `${port}.json`)
})

export const apiClientFor = Effect.fnUntraced(function* (record: SessionRecord) {
  return yield* HttpApiClient.make(Api, { baseUrl: record.apiUrl }).pipe(
    // The layer hands this record's password to the client middleware and holds no resource.
    Effect.provide(
      HttpApiMiddleware.layerClient(Authorization, ({ next, request }) =>
        next(HttpClientRequest.basicAuth(request, Username, Redacted.value(record.password))),
      ),
    ),
  )
})

export type ApiClient = Effect.Success<ReturnType<typeof apiClientFor>>

/** The DevTools port `target` addresses: `--session`, else `--port`, else `server.port` from the config file. */
export const targetPort = Effect.fnUntraced(function* (target: SessionTarget) {
  const { settings } = yield* SessionConfig

  return Option.getOrElse(
    Option.orElse(target.session, () => target.port),
    () => settings.server.port,
  )
})

const live = Effect.fnUntraced(function* (port: number) {
  const record = yield* readSessionRecord(port).pipe(Effect.orElseSucceed(() => Option.none<SessionRecord>()))

  if (Option.isNone(record)) {
    return yield* NoSession.make({ port, record: "Missing" })
  }

  const probe = yield* probeSession(record.value)

  if (!SessionProbe.$is("Answers")(probe)) {
    return yield* NoSession.make({ port, record: "Stale" })
  }

  yield* warnOnOtherVersion(probe.info)

  const found: LiveSession = { record: record.value, info: probe.info }

  return found
})

export const checkSessionAccess = Effect.fnUntraced(function* (
  target: SessionTarget,
  access: Access,
  record: SessionRecord,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const port = record.port
  const adopted = target.adopt || Option.isSome(target.session)

  yield* Effect.annotateCurrentSpan({ "session.port": port, "session.access": access })

  const cwd = yield* fs.realPath(".").pipe(Effect.orElseSucceed(() => path.resolve(".")))
  const cwdMatch = isWithin({ path, sessionCwd: record.cwd, directory: cwd })

  if (!cwdMatch && access === "write" && !adopted) {
    return yield* SessionNotAdopted.make({ port, cwd, sessionCwd: record.cwd })
  }

  if (!cwdMatch) {
    yield* Console.error(
      `efftui: the session on port ${port} was started in ${record.cwd}, which does not contain ${cwd} (cwdMatch: false)`,
    )
  }

  return { cwd, cwdMatch }
})

const resolving = <E, R>(find: (port: number) => Effect.Effect<LiveSession, E, R>) =>
  Effect.fn("Cli.resolveSession")(function* (target: SessionTarget, access: Access) {
    const port = yield* targetPort(target)
    const { record } = yield* find(port)
    const location = yield* checkSessionAccess(target, access, record)
    const client = yield* apiClientFor(record)

    return { record, client, ...location }
  })

/**
 * The live session `target` addresses. A session whose record `cwd` is the working directory or
 * contains it can be read and written. One started elsewhere can be read, and written only when the target adopts it,
 * with a notice on stderr either way; otherwise a write fails with `SessionNotAdopted`. With no live session on the
 * port it fails with `NoSession`.
 */
export const findSession = resolving(live)

/** `findSession`, except that with no live session on the port, one is started (`ensureSession`). */
export const resolveSession = resolving((port) =>
  live(port).pipe(Effect.catchTag("NoSession", () => ensureSession(port))),
)

/** Starts a session on the port `target` addresses when none is live there. */
export const ensureTarget = Effect.fn("Cli.ensureSession")(function* (target: SessionTarget) {
  const port = yield* targetPort(target)
  const found = yield* liveSession(port)

  if (Option.isNone(found)) {
    yield* ensureSession(port)
  }
})

export type ResolvedSession = Effect.Success<ReturnType<typeof resolveSession>>
