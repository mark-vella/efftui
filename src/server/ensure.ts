import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as Config from "effect/Config"
import * as Console from "effect/Console"
import * as Context from "effect/Context"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import type * as PlatformError from "effect/PlatformError"
import * as Predicate from "effect/Predicate"
import * as Record from "effect/Record"
import * as Ref from "effect/Ref"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
// The detached serve writes its log through a file descriptor, which Effect's FileSystem.File does not expose.
import { closeSync, openSync } from "node:fs"

import { stateDirectory } from "@efftui/app/state-directory.ts"
import { Port } from "@efftui/config/Port.ts"

import packageJson from "#package.json" with { type: "json" }

import * as Api from "./Api.ts"
import { acquireStartLock, Pid } from "./lock.ts"
import * as SessionRecord from "./record.ts"
import { StateUnavailable } from "./state-error.ts"
import * as StopOutcome from "./stop-outcome.ts"

export { StateUnavailable } from "./state-error.ts"

export type SessionTimings = {
  /** How often ensure reads the record and probes its session. */
  readonly poll: Duration.Duration
  /** How long ensure waits for a ready session, from its start or from the `serve` it spawned. */
  readonly ready: Duration.Duration
  /** How many probes in a row may time out before ensure treats the session as hung and terminates it. */
  readonly hungAfter: number
  /** How long a stop waits after SIGTERM before it sends SIGKILL. */
  readonly stopGrace: Duration.Duration
  /** How long a stop waits after SIGKILL before it gives up. */
  readonly killWait: Duration.Duration
}

export const SessionTimings = Context.Reference<SessionTimings>("efftui/server/SessionTimings", {
  defaultValue: () => ({
    poll: Duration.millis(25),
    ready: Duration.seconds(15),
    hungAfter: 3,
    stopGrace: Duration.seconds(10),
    killWait: Duration.seconds(5),
  }),
})

/** The command that runs efftui: the compiled binary itself, or the runtime with its entry script. */
export const EfftuiCommand = Context.Reference<readonly [string, ...Array<string>]>("efftui/server/EfftuiCommand", {
  defaultValue: () => (Bun.main.startsWith("/$bunfs/") ? [process.execPath] : [process.execPath, Bun.main]),
})

export class EnsureTimedOut extends Schema.TaggedError<EnsureTimedOut, { readonly brand: unique symbol }>()(
  "EnsureTimedOut",
  {
    port: Port,
    timeout: Schema.Duration,
    log: Schema.String,
  },
) {
  override get message() {
    return `No efftui session on port ${this.port} was ready within ${Duration.format(this.timeout)}. Check ${this.log} for startup details`
  }
}

export class ServeFailed extends Schema.TaggedError<ServeFailed, { readonly brand: unique symbol }>()("ServeFailed", {
  port: Port,
  exitCode: Schema.Int.pipe(Schema.OptionFromNullOr),
  signal: Schema.String.pipe(Schema.OptionFromNullOr),
  log: Schema.String,
  command: Schema.String.pipe(Schema.optionalKey),
  cause: Schema.Defect().pipe(Schema.optionalKey),
}) {
  override get message() {
    const how = Option.match(this.exitCode, {
      onSome: (code) => `exited with code ${code}`,
      onNone: () =>
        Option.match(this.signal, { onSome: (signal) => `ended on ${signal}`, onNone: () => "could not start" }),
    })

    return `efftui serve for port ${this.port} ${how} before its session was ready. Check ${this.log} for startup details`
  }
}

export class SessionStillRunning extends Schema.TaggedError<SessionStillRunning, { readonly brand: unique symbol }>()(
  "SessionStillRunning",
  {
    port: Port,
    pid: Pid,
  },
) {
  override get message() {
    return `The session on port ${this.port} (process ${this.pid}) is still running after SIGKILL. Check that process before starting another session on this port`
  }
}

export class SessionChanged extends Schema.TaggedError<SessionChanged, { readonly brand: unique symbol }>()(
  "SessionChanged",
  {
    port: Port,
    id: Api.InstanceId,
    pid: Pid,
  },
) {
  override get message() {
    return `The session record on port ${this.port} changed before process ${this.pid} could be signalled; retry the command`
  }
}

const stateUnavailable = (port: number) => (error: { readonly message: string }) =>
  StateUnavailable.make({ port, detail: error.message })

const stateFailures = (port: number) => ({
  ConfigError: stateUnavailable(port),
  PlatformError: stateUnavailable(port),
})

export type SessionStopped = typeof SessionStopped.Type

/** What `efftui session stop` did. `forced`: the session outlived SIGTERM and was killed. */
export const SessionStopped = Schema.TaggedUnion({
  Stopped: { port: Port, id: Api.InstanceId, pid: Pid, forced: Schema.Boolean },
  NotRunning: { port: Port },
})

/** A session that answers as itself, with what it answered. */
export type LiveSession = { readonly record: SessionRecord.SessionRecord; readonly info: Api.SessionInfo }

const serveLogFile = (path: Path.Path) =>
  stateDirectory(path, "log").pipe(Config.map((directory) => path.join(directory, "serve.log")))

const startingFile = Effect.fnUntraced(function* (port: number) {
  const path = yield* Path.Path

  return yield* stateDirectory(path, "sessions").pipe(
    Config.map((directory) => path.join(directory, `${port}.starting`)),
  )
})

const decodePid = Schema.decodeUnknownOption(Schema.FiniteFromString.pipe(Schema.decodeTo(Pid)))

const passedToServe = ["HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "PATH", "TMPDIR"] as const

const serveEnvironment = Effect.forEach(
  passedToServe,
  (name) => Config.option(Config.String(name)).pipe(Effect.map(Option.map((value) => [name, value] as const))),
  { concurrency: 1 },
).pipe(Effect.map(Function.flow(Array.getSomes, Record.fromEntries)))

const whileAlive = (maybePid: Option.Option<Pid>) =>
  Option.match(maybePid, {
    onNone: () => Effect.succeedNone,
    onSome: (found) =>
      SessionRecord.isAlive(found).pipe(Effect.map((alive) => (alive ? Option.some(found) : Option.none()))),
  })

const sendSignal = (pid: Pid, name: "SIGTERM" | "SIGKILL") =>
  Effect.try({ try: () => process.kill(pid, name), catch: () => "gone" as const }).pipe(Effect.ignore)

const waitForExit = Effect.fnUntraced(function* (pid: Pid, within: Duration.Duration) {
  const { poll } = yield* SessionTimings

  return yield* SessionRecord.isAlive(pid).pipe(
    Effect.repeat({ schedule: Schedule.spaced(poll), until: (alive) => !alive }),
    Effect.timeoutOption(within),
    Effect.map(Option.isSome),
  )
})

const removeMatchingSessionRecord = Effect.fn("Session.forgetRecord")(function* (record: SessionRecord.SessionRecord) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* stateDirectory(path, "sessions")
  const file = path.join(directory, `${record.port}.json`)

  yield* acquireStartLock(record.port)

  const maybeRecord = yield* SessionRecord.readSessionRecord(record.port)

  if (Option.exists(maybeRecord, SessionRecord.namesSession(record))) {
    yield* fs.remove(file).pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.void))
  }
}, Effect.scoped)

const terminate = Effect.fn("Session.terminate")(function* (record: SessionRecord.SessionRecord) {
  const { stopGrace, killWait } = yield* SessionTimings

  const signalMatchingSession = Effect.fnUntraced(function* (name: "SIGTERM" | "SIGKILL") {
    yield* acquireStartLock(record.port)

    yield* SessionRecord.readSessionRecord(record.port).pipe(
      Effect.filterOrFail(
        (maybeRecord) => Option.exists(maybeRecord, SessionRecord.namesSession(record)),
        () => SessionChanged.make({ port: record.port, id: record.id, pid: record.pid }),
      ),
    )

    yield* sendSignal(record.pid, name)
  }, Effect.scoped)

  yield* Effect.annotateCurrentSpan({ pid: record.pid, port: record.port })
  yield* signalMatchingSession("SIGTERM")

  const stoppedGracefully = yield* waitForExit(record.pid, stopGrace)
  const forced = !stoppedGracefully

  if (forced) {
    yield* signalMatchingSession("SIGKILL")

    yield* waitForExit(record.pid, killWait).pipe(
      Effect.filterOrFail(
        (gone) => gone,
        () => SessionStillRunning.make({ port: record.port, pid: record.pid }),
      ),
    )
  }

  yield* removeMatchingSessionRecord(record)

  const outcome = yield* StopOutcome.takeStopOutcome(record).pipe(Effect.map(Option.getOrUndefined))

  if (outcome !== undefined) {
    yield* StopOutcome.StopOutcome.match(outcome, {
      Completed: () => Effect.void,
      Failed: (failed) => failed.failure,
    })
  } else if (!forced) {
    return yield* StopOutcome.SessionStopUnconfirmed.make({ port: record.port, id: record.id, pid: record.pid })
  }

  return forced
})

type Serving = {
  readonly pid: Pid
  readonly exit: Deferred.Deferred<{ readonly code: number | null; readonly signal: string | null }, ServeFailed>
}

const spawnServe = Effect.fn("Session.spawnServe")(function* (port: number, log: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const [command, ...prefix] = yield* EfftuiCommand
  const env = yield* serveEnvironment
  const exit = yield* Deferred.make<{ readonly code: number | null; readonly signal: string | null }, ServeFailed>()

  const spawnFailure = (cause: unknown) =>
    ServeFailed.make({ port, exitCode: Option.none(), signal: Option.none(), log, command, cause })

  yield* fs.makeDirectory(path.dirname(log), { recursive: true })

  const child: ChildProcess = yield* Effect.acquireUseRelease(
    Effect.try({
      try: () => openSync(log, "a", 0o600),
      catch: (cause) => StateUnavailable.make({ port, detail: `open ${log} for append failed`, cause }),
    }),
    (output) =>
      Effect.try({
        try: () =>
          spawn(command, [...prefix, "serve", "--port", `${port}`], {
            detached: true,
            stdio: ["ignore", output, output],
            env,
          }),
        catch: spawnFailure,
      }),
    (output) => Effect.sync(() => closeSync(output)),
  )

  yield* Effect.sync(() => {
    child.once("exit", (code, exitSignal) => Deferred.doneUnsafe(exit, Effect.succeed({ code, signal: exitSignal })))
    child.once("error", (cause) => Deferred.doneUnsafe(exit, spawnFailure(cause)))
    child.unref()
  })

  if (Predicate.isUndefined(child.pid)) {
    const ended = yield* Deferred.await(exit)

    return yield* ServeFailed.make({
      port,
      exitCode: Option.fromNullOr(ended.code),
      signal: Option.fromNullOr(ended.signal),
      log,
    })
  }

  yield* Effect.annotateCurrentSpan({ pid: child.pid })

  const serving: Serving = { pid: Pid.make(child.pid), exit }

  return serving
})

type Timeouts = { readonly record: SessionRecord.SessionRecord; readonly count: number }

type Progress = {
  readonly deadline: number
  readonly spawned: Option.Option<Serving>
  readonly starting: Option.Option<Pid>
  readonly timeouts: Option.Option<Timeouts>
}

const countOf = (maybeTimeouts: Option.Option<Timeouts>) =>
  maybeTimeouts.pipe(
    Option.map((timeouts) => timeouts.count),
    Option.getOrElse(() => 0),
  )

/** The live session on `port`: its record, and the API answering `GET /api/info` as that record's session. */
export const liveSession = Effect.fn("Session.live")(function* (port: number) {
  const record = yield* SessionRecord.recordIfReadable(port).pipe(Effect.map(Option.getOrUndefined))

  if (record === undefined) {
    return Option.none<LiveSession>()
  }

  const probe = yield* SessionRecord.probeSession(record)

  return SessionRecord.SessionProbe.$is("Answers")(probe) ? Option.some({ record, info: probe.info }) : Option.none()
})

/** Warns on stderr when `info` comes from a session another efftui version started; it is used anyway, because contracts change only additively. */
export const warnOnOtherVersion = (info: Api.SessionInfo) =>
  info.version === packageJson.version
    ? Effect.void
    : Console.error(`efftui: session ${info.pid} runs efftui ${info.version}; efftui session restart replaces it`)

/**
 * The ready session on `port`, started when there is none. A session answering as its record names, with its
 * DevTools listener `Listening`, is ready. One whose listener `Failed` fails with `IngestUnavailable` and stays up.
 * A session whose probes time out `hungAfter` times in a row is terminated and replaced. Gives up after `ready`
 * without a ready session, counted again from a spawn, and at once when the spawned `serve` exits with a failure.
 */
export const ensureSession = Effect.fn("Session.ensure")(
  function* (port: number) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const timings = yield* SessionTimings
    const log = yield* serveLogFile(path)
    const marker = yield* startingFile(port)

    const deadlineFrom = Clock.currentTimeMillis.pipe(Effect.map((now) => now + Duration.toMillis(timings.ready)))

    const firstDeadline = yield* deadlineFrom

    const progress = yield* Ref.make<Progress>({
      deadline: firstDeadline,
      spawned: Option.none(),
      starting: Option.none(),
      timeouts: Option.none(),
    })

    yield* Effect.annotateCurrentSpan({ port })

    const observe = (
      maybeObservation: Option.Option<{
        readonly record: SessionRecord.SessionRecord
        readonly probe: SessionRecord.SessionProbe
      }>,
    ) =>
      Ref.modify(progress, (state) => {
        const maybeTimeouts = maybeObservation.pipe(
          Option.filter((seen) => SessionRecord.SessionProbe.$is("TimedOut")(seen.probe)),
          Option.map((seen) => {
            const maybePrevious = Option.filter(state.timeouts, (timeout) =>
              Function.pipe(seen.record, SessionRecord.namesSession(timeout.record)),
            )

            return { record: seen.record, count: countOf(maybePrevious) + 1 }
          }),
        )

        return [countOf(maybeTimeouts), { ...state, timeouts: maybeTimeouts }]
      })

    const logUnreadableMarker = (error: PlatformError.PlatformError) =>
      Effect.logDebug("Starting marker not readable", error).pipe(Effect.annotateLogs({ port }))

    const otherStarter = Effect.gen(function* () {
      const maybeInfo = yield* fs.stat(marker).pipe(Effect.tapError(logUnreadableMarker), Effect.option)
      const now = yield* DateTime.now

      const fresh = maybeInfo.pipe(
        Option.flatMap((info) => info.mtime),
        Option.exists((mtime) =>
          DateTime.fromDateUnsafe(mtime).pipe(DateTime.distance(now), Duration.isLessThan(timings.ready)),
        ),
      )

      if (!fresh) {
        return Option.none<Pid>()
      }

      const maybePid = yield* fs
        .readFileString(marker)
        .pipe(Effect.map(decodePid), Effect.tapError(logUnreadableMarker), Effect.orElseSucceed(Option.none))

      return yield* whileAlive(maybePid)
    })

    const start = Effect.gen(function* () {
      yield* acquireStartLock(port)

      const record = yield* SessionRecord.recordIfReadable(port).pipe(Effect.map(Option.getOrUndefined))

      if (record !== undefined) {
        const probe = yield* SessionRecord.probeSession(record)

        yield* observe(Option.some({ record, probe }))

        if (!SessionRecord.SessionProbe.$is("Silent")(probe)) {
          return
        }
      } else {
        yield* observe(Option.none())
      }

      const maybeOtherPid = yield* otherStarter

      if (Option.isSome(maybeOtherPid)) {
        return yield* Ref.update(progress, (state) => ({ ...state, starting: maybeOtherPid }))
      }

      const serving = yield* spawnServe(port, log)

      yield* fs.writeFileString(marker, `${serving.pid}`, { mode: 0o600 })

      const deadline = yield* deadlineFrom

      yield* Ref.update(progress, (state) => ({
        ...state,
        deadline,
        spawned: Option.some(serving),
        starting: Option.some(serving.pid),
      }))
    }).pipe(Effect.scoped)

    const startUnlessStarting = Effect.gen(function* () {
      const { starting: maybeStarting } = yield* Ref.get(progress)
      const maybeStillStarting = yield* whileAlive(maybeStarting)

      if (Option.isNone(maybeStillStarting)) {
        yield* start
      }
    })

    const replaceIfHung = Effect.fnUntraced(function* (record: SessionRecord.SessionRecord, count: number) {
      if (count < timings.hungAfter) {
        return
      }

      yield* Effect.logWarning("Session does not answer; terminating it").pipe(
        Effect.annotateLogs({ port, pid: record.pid, timeouts: count }),
      )

      const replaceAnyway = (failure: StopOutcome.SessionStopUnconfirmed | StopOutcome.SessionStopFailed) =>
        Effect.logWarning("Replacing a session that did not confirm a clean stop", failure).pipe(
          Effect.annotateLogs({ port, pid: record.pid, id: record.id }),
          Effect.andThen(
            Console.error(`efftui: replacing session ${record.pid} (${record.id}) on port ${port}; ${failure.message}`),
          ),
        )

      yield* terminate(record).pipe(
        Effect.catchTags({ SessionStopUnconfirmed: replaceAnyway, SessionStopFailed: replaceAnyway }),
      )
      yield* observe(Option.none())
      yield* start
    })

    const spawnedFailed = Effect.gen(function* () {
      const spawned = yield* Ref.get(progress).pipe(Effect.map((state) => Option.getOrUndefined(state.spawned)))

      if (spawned === undefined) {
        return
      }

      const hasExited = yield* Deferred.isDone(spawned.exit)

      if (!hasExited) {
        return
      }

      const ended = yield* Deferred.await(spawned.exit)

      if (ended.code === 0) {
        return yield* Ref.update(progress, (state) => ({ ...state, spawned: Option.none() }))
      }

      return yield* ServeFailed.make({
        port,
        exitCode: Option.fromNullOr(ended.code),
        signal: Option.fromNullOr(ended.signal),
        log,
      })
    })

    const ready = (live: LiveSession) =>
      Api.IngestStatus.match(live.info.ingestStatus, {
        Listening: () => Effect.succeedSome(live),
        Failed: (failed) => Api.IngestUnavailable.make({ port, reason: failed.reason }),
        Starting: () => Effect.succeedNone,
        Stopped: () => Effect.succeedNone,
      })

    const step = Effect.gen(function* () {
      yield* spawnedFailed

      const maybeRecord = yield* SessionRecord.recordIfReadable(port)

      const maybeLive: Option.Option<LiveSession> = yield* Option.match(maybeRecord, {
        onNone: () =>
          observe(Option.none()).pipe(Effect.andThen(startUnlessStarting), Effect.as(Option.none<LiveSession>())),
        onSome: Effect.fnUntraced(function* (record) {
          const probe = yield* SessionRecord.probeSession(record)
          const count = yield* observe(Option.some({ record, probe }))

          return yield* SessionRecord.SessionProbe.$match(probe, {
            Answers: (answering) => ready({ record, info: answering.info }),
            TimedOut: () => replaceIfHung(record, count).pipe(Effect.as(Option.none<LiveSession>())),
            Silent: () => startUnlessStarting.pipe(Effect.as(Option.none<LiveSession>())),
          })
        }),
      })

      if (Option.isSome(maybeLive)) {
        return maybeLive
      }

      const { deadline } = yield* Ref.get(progress)

      yield* Clock.currentTimeMillis.pipe(
        Effect.filterOrFail(
          (now) => now <= deadline,
          () => EnsureTimedOut.make({ port, timeout: timings.ready, log }),
        ),
      )

      return maybeLive
    })

    const live = yield* step.pipe(
      Effect.repeat({ schedule: Schedule.spaced(timings.poll), until: Option.isSome }),
      Effect.flatMap(
        Option.match({ onNone: () => Effect.die("Ensure stopped without a session"), onSome: Effect.succeed }),
      ),
    )

    const { spawned: maybeSpawned } = yield* Ref.get(progress)

    if (Option.exists(maybeSpawned, (child) => child.pid === live.record.pid)) {
      yield* Console.error(`efftui: started session ${live.record.pid} on port ${port}; its log is ${live.record.log}`)
    } else {
      yield* warnOnOtherVersion(live.info)
    }

    return live
  },
  (effect, port) => effect.pipe(Effect.catchTags(stateFailures(port))),
)

/**
 * Stops the session on `port`: SIGTERM, then SIGKILL after `stopGrace`, then removes its record if it still names
 * that session. A record whose API refuses or answers as another session is stale: it is removed and nothing is
 * signalled, since its pid may belong to another program now.
 */
export const stopSession = Effect.fn("Session.stop")(function* <E = never, R = never>(
  port: number,
  authorize?: (record: SessionRecord.SessionRecord) => Effect.Effect<void, E, R>,
) {
  const record = yield* SessionRecord.readSessionRecord(port).pipe(
    Effect.catchTags(stateFailures(port)),
    Effect.map(Option.getOrUndefined),
  )

  if (record === undefined) {
    return SessionStopped.cases.NotRunning.make({ port })
  }

  const probe = yield* SessionRecord.probeSession(record)

  if (SessionRecord.SessionProbe.$is("Silent")(probe)) {
    yield* removeMatchingSessionRecord(record).pipe(Effect.catchTags(stateFailures(port)))

    return SessionStopped.cases.NotRunning.make({ port })
  }

  if (authorize) {
    yield* authorize(record)
  }

  return yield* terminate(record).pipe(
    Effect.catchTags(stateFailures(port)),
    Effect.map((forced) => SessionStopped.cases.Stopped.make({ port, id: record.id, pid: record.pid, forced })),
  )
})
