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
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Predicate from "effect/Predicate"
import * as Record from "effect/Record"
import * as Ref from "effect/Ref"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { closeSync, openSync } from "node:fs"

import { stateDirectory } from "@efftui/app/state-directory.ts"
import { Port } from "@efftui/config/Port.ts"

import packageJson from "#package.json" with { type: "json" }

import { IngestStatus, IngestUnavailable, InstanceId } from "./Api.ts"
import type { SessionInfo } from "./Api.ts"
import { acquireStartLock, Pid } from "./lock.ts"
import { isAlive, namesSession, probeSession, readSessionRecord, SessionProbe } from "./record.ts"
import type { SessionRecord } from "./record.ts"
import { StateUnavailable } from "./state-error.ts"
import { SessionStopUnconfirmed, StopOutcome, takeStopOutcome } from "./stop-outcome.ts"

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
  exitCode: Schema.OptionFromNullOr(Schema.Int),
  signal: Schema.OptionFromNullOr(Schema.String),
  log: Schema.String,
  command: Schema.optionalKey(Schema.String),
  cause: Schema.optionalKey(Schema.Defect()),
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
    return `The session on port ${this.port} (process ${this.pid}) is still running after SIGKILL`
  }
}

export class SessionChanged extends Schema.TaggedError<SessionChanged, { readonly brand: unique symbol }>()(
  "SessionChanged",
  {
    port: Port,
    id: InstanceId,
    pid: Pid,
  },
) {
  override get message() {
    return `The session record on port ${this.port} changed before process ${this.pid} could be signalled; retry the command`
  }
}

const stateUnavailable = (port: number) => (error: { readonly message: string }) =>
  Effect.fail(StateUnavailable.make({ port, detail: error.message }))

const stateFailures = (port: number) => ({
  ConfigError: stateUnavailable(port),
  PlatformError: stateUnavailable(port),
})

/** What `efftui session stop` did. `forced`: the session outlived SIGTERM and was killed. */
export const SessionStopped = Schema.TaggedUnion({
  Stopped: { port: Port, id: InstanceId, pid: Pid, forced: Schema.Boolean },
  NotRunning: { port: Port },
})

export type SessionStopped = typeof SessionStopped.Type

/** A session that answers as itself, with what it answered. */
export type LiveSession = { readonly record: SessionRecord; readonly info: SessionInfo }

const serveLogFile = (path: Path.Path) =>
  stateDirectory(path, "log").pipe(Config.map((directory) => path.join(directory, "serve.log")))

const startingFile = Effect.fnUntraced(function* (port: number) {
  const path = yield* Path.Path
  const directory = yield* stateDirectory(path, "sessions")

  return path.join(directory, `${port}.starting`)
})

const decodePid = Schema.decodeUnknownOption(Schema.FiniteFromString.pipe(Schema.decodeTo(Pid)))

const passedToServe = ["HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "PATH", "TMPDIR"] as const

const serveEnvironment = Effect.forEach(
  passedToServe,
  (name) => Config.option(Config.String(name)).pipe(Effect.map(Option.map((value) => [name, value] as const))),
  { concurrency: 1 },
).pipe(Effect.map((entries) => Record.fromEntries(Array.getSomes(entries))))

const whileAlive = (pid: Option.Option<Pid>) =>
  Option.match(pid, {
    onNone: () => Effect.succeedNone,
    onSome: (found) => Effect.map(isAlive(found), (alive) => (alive ? Option.some(found) : Option.none())),
  })

const signal = (pid: Pid, name: "SIGTERM" | "SIGKILL") =>
  Effect.try({ try: () => process.kill(pid, name), catch: () => "gone" as const }).pipe(Effect.ignore)

const exited = Effect.fnUntraced(function* (pid: Pid, within: Duration.Duration) {
  const { poll } = yield* SessionTimings

  const gone = yield* isAlive(pid).pipe(
    Effect.repeat({ schedule: Schedule.spaced(poll), until: (alive) => !alive }),
    Effect.timeoutOption(within),
  )

  return Option.isSome(gone)
})

const removeMatchingSessionRecord = Effect.fn("Session.forgetRecord")(function* (record: SessionRecord) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* stateDirectory(path, "sessions")
  const file = path.join(directory, `${record.port}.json`)

  yield* Effect.scoped(
    acquireStartLock(record.port).pipe(
      Effect.andThen(readSessionRecord(record.port)),
      Effect.flatMap((current) =>
        Option.exists(current, namesSession(record))
          ? fs.remove(file).pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.void))
          : Effect.void,
      ),
    ),
  )
})

const terminate = Effect.fn("Session.terminate")(function* (record: SessionRecord) {
  const { stopGrace, killWait } = yield* SessionTimings

  const signalMatchingSession = Effect.fnUntraced(function* (name: "SIGTERM" | "SIGKILL") {
    yield* acquireStartLock(record.port)

    const current = yield* readSessionRecord(record.port)

    if (!Option.exists(current, namesSession(record))) {
      return yield* SessionChanged.make({ port: record.port, id: record.id, pid: record.pid })
    }

    yield* signal(record.pid, name)
  }, Effect.scoped)

  yield* Effect.annotateCurrentSpan({ pid: record.pid, port: record.port })
  yield* signalMatchingSession("SIGTERM")

  const stoppedGracefully = yield* exited(record.pid, stopGrace)
  const forced = !stoppedGracefully

  if (forced) {
    yield* signalMatchingSession("SIGKILL")

    const killed = yield* exited(record.pid, killWait)

    if (!killed) {
      return yield* SessionStillRunning.make({ port: record.port, pid: record.pid })
    }
  }

  yield* removeMatchingSessionRecord(record)

  const outcome = yield* takeStopOutcome(record)

  if (Option.isSome(outcome)) {
    yield* StopOutcome.match(outcome.value, {
      Completed: () => Effect.void,
      Failed: ({ failure }) => Effect.fail(failure),
    })
  } else if (!forced) {
    return yield* SessionStopUnconfirmed.make({ port: record.port, id: record.id, pid: record.pid })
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
    child.once("error", (cause) => Deferred.doneUnsafe(exit, Effect.fail(spawnFailure(cause))))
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

type Progress = {
  readonly deadline: number
  readonly spawned: Option.Option<Serving>
  readonly starting: Option.Option<Pid>
  readonly timeouts: Option.Option<{ readonly record: SessionRecord; readonly count: number }>
}

/** The live session on `port`: its record, and the API answering `GET /api/info` as that record's session. */
export const liveSession = Effect.fn("Session.live")(function* (port: number) {
  const found = yield* readSessionRecord(port).pipe(Effect.orElseSucceed(() => Option.none<SessionRecord>()))

  if (Option.isNone(found)) {
    return Option.none<LiveSession>()
  }

  const probe = yield* probeSession(found.value)

  return SessionProbe.$is("Answers")(probe) ? Option.some({ record: found.value, info: probe.info }) : Option.none()
})

/** Warns on stderr when `info` comes from a session another efftui version started; it is used anyway, because contracts change only additively. */
export const warnOnOtherVersion = (info: SessionInfo) =>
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
    const deadlineFrom = Effect.map(Clock.currentTimeMillis, (now) => now + Duration.toMillis(timings.ready))
    const firstDeadline = yield* deadlineFrom

    const progress = yield* Ref.make<Progress>({
      deadline: firstDeadline,
      spawned: Option.none(),
      starting: Option.none(),
      timeouts: Option.none(),
    })

    yield* Effect.annotateCurrentSpan({ port })

    const observe = (observation: Option.Option<{ readonly record: SessionRecord; readonly probe: SessionProbe }>) =>
      Ref.modify(progress, (state) => {
        const timeouts = Option.flatMap(observation, ({ record, probe }) => {
          if (!SessionProbe.$is("TimedOut")(probe)) {
            return Option.none()
          }

          const previous = Option.filter(state.timeouts, (timeout) => namesSession(timeout.record)(record))
          const count = Option.match(previous, { onNone: () => 1, onSome: (timeout) => timeout.count + 1 })

          return Option.some({ record, count })
        })

        return [Option.match(timeouts, { onNone: () => 0, onSome: ({ count }) => count }), { ...state, timeouts }]
      })

    const otherStarter = Effect.gen(function* () {
      const stat = yield* fs.stat(marker).pipe(Effect.option)
      const now = yield* DateTime.now

      const fresh = stat.pipe(
        Option.flatMap(({ mtime }) => mtime),
        Option.exists((mtime) =>
          DateTime.fromDateUnsafe(mtime).pipe(DateTime.distance(now), Duration.isLessThan(timings.ready)),
        ),
      )

      if (!fresh) {
        return Option.none<Pid>()
      }

      const pid = yield* fs.readFileString(marker).pipe(Effect.map(decodePid), Effect.orElseSucceed(Option.none))

      return yield* whileAlive(pid)
    })

    const start = Effect.gen(function* () {
      yield* acquireStartLock(port)

      const current = yield* readSessionRecord(port).pipe(Effect.orElseSucceed(() => Option.none<SessionRecord>()))

      if (Option.isSome(current)) {
        const probe = yield* probeSession(current.value)

        yield* observe(Option.some({ record: current.value, probe }))

        if (!SessionProbe.$is("Silent")(probe)) {
          return
        }
      } else {
        yield* observe(Option.none())
      }

      const other = yield* otherStarter

      if (Option.isSome(other)) {
        return yield* Ref.update(progress, (state) => ({ ...state, starting: other }))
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
      const { starting } = yield* Ref.get(progress)
      const stillStarting = yield* whileAlive(starting)

      if (Option.isNone(stillStarting)) {
        yield* start
      }
    })

    const replaceIfHung = Effect.fnUntraced(function* (record: SessionRecord, count: number) {
      if (count < timings.hungAfter) {
        return
      }

      yield* Effect.logWarning("Session does not answer; terminating it").pipe(
        Effect.annotateLogs({ port, pid: record.pid, timeouts: count }),
      )
      yield* terminate(record).pipe(
        Effect.catchTag(["SessionStopUnconfirmed", "SessionStopFailed"], (failure) =>
          Effect.logWarning("Replacing a session that did not confirm a clean stop", failure).pipe(
            Effect.annotateLogs({ port, pid: record.pid, id: record.id }),
            Effect.andThen(
              Console.error(
                `efftui: replacing session ${record.pid} (${record.id}) on port ${port}; ${failure.message}`,
              ),
            ),
          ),
        ),
      )
      yield* observe(Option.none())
      yield* start
    })

    const spawnedFailed = Effect.gen(function* () {
      const { spawned } = yield* Ref.get(progress)

      if (Option.isNone(spawned)) {
        return
      }

      const hasExited = yield* Deferred.isDone(spawned.value.exit)

      if (!hasExited) {
        return
      }

      const ended = yield* Deferred.await(spawned.value.exit)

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
      IngestStatus.match(live.info.ingestStatus, {
        Listening: () => Effect.succeedSome(live),
        Failed: ({ reason }) => Effect.fail(IngestUnavailable.make({ port, reason })),
        Starting: () => Effect.succeedNone,
        Stopped: () => Effect.succeedNone,
      })

    const step = Effect.gen(function* () {
      yield* spawnedFailed

      const found = yield* readSessionRecord(port).pipe(Effect.orElseSucceed(() => Option.none<SessionRecord>()))

      const live: Option.Option<LiveSession> = yield* Option.match(found, {
        onNone: () =>
          observe(Option.none()).pipe(Effect.andThen(startUnlessStarting), Effect.as(Option.none<LiveSession>())),
        onSome: Effect.fnUntraced(function* (record) {
          const probe = yield* probeSession(record)
          const count = yield* observe(Option.some({ record, probe }))

          return yield* SessionProbe.$match(probe, {
            Answers: ({ info }) => ready({ record, info }),
            TimedOut: () => replaceIfHung(record, count).pipe(Effect.as(Option.none<LiveSession>())),
            Silent: () => startUnlessStarting.pipe(Effect.as(Option.none<LiveSession>())),
          })
        }),
      })

      if (Option.isSome(live)) {
        return live
      }

      const { deadline } = yield* Ref.get(progress)

      const now = yield* Clock.currentTimeMillis

      if (now > deadline) {
        return yield* EnsureTimedOut.make({ port, timeout: timings.ready, log })
      }

      return live
    })

    const live = yield* step.pipe(
      Effect.repeat({ schedule: Schedule.spaced(timings.poll), until: Option.isSome }),
      Effect.flatMap(
        Option.match({ onNone: () => Effect.die("Ensure stopped without a session"), onSome: Effect.succeed }),
      ),
    )

    const { spawned } = yield* Ref.get(progress)

    if (Option.exists(spawned, ({ pid }) => pid === live.record.pid)) {
      yield* Console.error(`efftui: started session ${live.record.pid} on port ${port}; its log is ${live.record.log}`)
    } else {
      yield* warnOnOtherVersion(live.info)
    }

    return live
  },
  (effect, port) => Effect.catchTags(effect, stateFailures(port)),
)

/**
 * Stops the session on `port`: SIGTERM, then SIGKILL after `stopGrace`, then removes its record if it still names
 * that session. A record whose API refuses or answers as another session is stale: it is removed and nothing is
 * signalled, since its pid may belong to another program now.
 */
export const stopSession = Effect.fn("Session.stop")(function* <E = never, R = never>(
  port: number,
  authorize?: (record: SessionRecord) => Effect.Effect<void, E, R>,
) {
  const found = yield* readSessionRecord(port).pipe(Effect.catchTags(stateFailures(port)))

  if (Option.isNone(found)) {
    return SessionStopped.cases.NotRunning.make({ port })
  }

  const record = found.value
  const probe = yield* probeSession(record)

  if (SessionProbe.$is("Silent")(probe)) {
    yield* removeMatchingSessionRecord(record).pipe(Effect.catchTags(stateFailures(port)))

    return SessionStopped.cases.NotRunning.make({ port })
  }

  if (authorize) {
    yield* authorize(record)
  }

  const forced = yield* terminate(record).pipe(Effect.catchTags(stateFailures(port)))

  return SessionStopped.cases.Stopped.make({ port, id: record.id, pid: record.pid, forced })
})
