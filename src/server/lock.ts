import { dlopen, FFIType, read } from "bun:ffi"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Predicate from "effect/Predicate"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
// flock(2) needs a file descriptor, which Effect's FileSystem.File does not expose.
import { closeSync, constants, fstatSync, ftruncateSync, openSync, writeSync } from "node:fs"

import { stateDirectory } from "@efftui/app/state-directory.ts"
import type { Port } from "@efftui/config/Port.ts"

export type Pid = typeof Pid.Type

/** A positive process id. */
export const Pid = Schema.Int.check(Schema.isGreaterThan(0)).pipe(Schema.brand("Pid"))

const decodePid = Schema.decodeUnknownOption(Schema.FiniteFromString.pipe(Schema.decodeTo(Pid)))

/** How long a starter waits for the start lock before it gives up (default 10 s). */
export const StartLockTimeout = Context.Reference<Duration.Duration>("efftui/server/StartLockTimeout", {
  defaultValue: () => Duration.seconds(10),
})

const StartLockPoll = Duration.millis(150)

export class StartLockHeld extends Schema.TaggedError<StartLockHeld, { readonly brand: unique symbol }>()(
  "StartLock.Held",
  {
    lock: Schema.String,
    holderPid: Pid.pipe(Schema.Option),
  },
) {
  override get message() {
    return `The start lock ${this.lock} is held by ${Option.match(this.holderPid, {
      onNone: () => "a starter that has not written its pid",
      onSome: (pid) => `process ${pid}`,
    })}. Retry once it has finished`
  }
}

export class StartLockUnavailable extends Schema.TaggedError<StartLockUnavailable, { readonly brand: unique symbol }>()(
  "StartLock.Unavailable",
  {
    lock: Schema.String,
    operation: Schema.Literals(["load", "open", "lock", "stat", "write"]),
    detail: Schema.String,
    errno: Schema.Int.pipe(Schema.optional),
    cause: Schema.Defect().pipe(Schema.optional),
  },
) {
  override get message() {
    return `The start lock ${this.lock} could not ${this.operation}: ${this.detail}`
  }
}

class StartLockChanged extends Schema.TaggedError<StartLockChanged, { readonly brand: unique symbol }>()(
  "StartLock.Changed",
  {
    lock: Schema.String,
  },
) {
  override get message() {
    return `The start lock ${this.lock} changed while taking it`
  }
}

const EINTR = 4

const LOCK_EX = 2

const LOCK_NB = 4

const detailOf = (cause: unknown) => (Predicate.isError(cause) ? cause.message : "an unknown failure")

const flockSignature = { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } as const

const errnoSignature = { args: [], returns: FFIType.ptr } as const

const bindLibc = () => {
  if (process.platform === "darwin") {
    const library = dlopen("/usr/lib/libSystem.B.dylib", { flock: flockSignature, __error: errnoSignature })

    return {
      flock: library.symbols.flock,
      errnoLocation: library.symbols.__error,
      wouldBlock: 35,
      close: () => library.close(),
    }
  }

  const library = dlopen("libc.so.6", { flock: flockSignature, __errno_location: errnoSignature })

  return {
    flock: library.symbols.flock,
    errnoLocation: library.symbols.__errno_location,
    wouldBlock: 11,
    close: () => library.close(),
  }
}

const loadLibc = (lock: string) =>
  Effect.acquireRelease(
    Effect.try({
      try: bindLibc,
      catch: (cause) => StartLockUnavailable.make({ lock, operation: "load", detail: detailOf(cause), cause }),
    }),
    (libc) => Effect.sync(libc.close),
  )

const close = (fd: number) => Effect.sync(() => closeSync(fd))

/**
 * Holds `sessions/<port>.lock` exclusively until the caller's scope closes. The file holds this process's pid.
 * The unlocked file is retained and reused. A crashed starter's lock can be taken over.
 * A starter that finds the lock held waits until `StartLockTimeout`,
 * then fails with `StartLockHeld` naming the holder's pid when the holder has written it.
 */
export const acquireStartLock = Effect.fn("StartLock.acquire")(function* (port: typeof Port.Type) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const timeout = yield* StartLockTimeout
  const directory = yield* stateDirectory(path, "sessions")
  const lock = path.join(directory, `${port}.lock`)

  yield* Effect.annotateCurrentSpan({ lock })
  yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })

  const libc = yield* loadLibc(lock)

  const unavailable = (operation: StartLockUnavailable["operation"]) => (cause: unknown) =>
    StartLockUnavailable.make({ lock, operation, detail: detailOf(cause), cause })

  const tryLock = (fd: number) =>
    Effect.suspend(() => {
      if (libc.flock(fd, LOCK_EX | LOCK_NB) === 0) {
        return Effect.succeed(true)
      }

      const errnoLocation = libc.errnoLocation()

      if (errnoLocation === null) {
        return Effect.die("libc returned no errno location")
      }

      const errno = read.i32(errnoLocation)

      return errno === libc.wouldBlock || errno === EINTR
        ? Effect.succeed(false)
        : StartLockUnavailable.make({ lock, operation: "lock", detail: `flock failed with errno ${errno}`, errno })
    })

  const holder = fs.readFileString(lock).pipe(
    Effect.map(decodePid),
    Effect.orElseSucceed(() => Option.none()),
  )

  const isAtPath = Effect.fnUntraced(function* (fd: number) {
    const own = yield* Effect.try({ try: () => fstatSync(fd, { bigint: true }), catch: unavailable("stat") })

    const maybeLinked = yield* fs.stat(lock).pipe(
      Effect.asSome,
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
      Effect.mapError(unavailable("stat")),
    )

    if (Option.isNone(maybeLinked)) {
      return false
    }

    const info = maybeLinked.value

    if (Option.isNone(info.ino)) {
      return yield* StartLockUnavailable.make({
        lock,
        operation: "stat",
        detail: "pathname has no inode metadata",
        cause: info,
      })
    }

    return info.dev === own.dev && info.ino.value === own.ino
  })

  const lockAtPath = Effect.fnUntraced(
    function* (fd: number) {
      const acquired = yield* tryLock(fd)

      if (!acquired) {
        const maybeHolderPid = yield* holder

        return yield* StartLockHeld.make({ lock, holderPid: maybeHolderPid })
      }

      yield* isAtPath(fd).pipe(
        Effect.filterOrFail(
          (same) => same,
          () => StartLockChanged.make({ lock }),
        ),
      )

      yield* Effect.try({
        try: () => {
          ftruncateSync(fd, 0)
          writeSync(fd, `${process.pid}`, 0)
        },
        catch: unavailable("write"),
      })
    },
    (effect, fd) => effect.pipe(Effect.onError(() => close(fd))),
  )

  const take = Effect.gen(function* () {
    const fd = yield* Effect.try({
      try: () => openSync(lock, constants.O_RDWR | constants.O_CREAT, 0o600),
      catch: unavailable("open"),
    })

    yield* lockAtPath(fd)

    return fd
  })

  const release = (fd: number) => close(fd).pipe(Effect.withSpan("StartLock.release", { attributes: { lock } }))

  yield* Effect.acquireRelease(take, release).pipe(
    Effect.retry({
      while: Predicate.or(Predicate.isTagged("StartLock.Held"), Predicate.isTagged("StartLock.Changed")),
      schedule: Schedule.max([Schedule.spaced(StartLockPoll).pipe(Schedule.jittered), Schedule.during(timeout)]),
    }),
    Effect.catchTags({
      "StartLock.Changed": (cause) =>
        StartLockUnavailable.make({
          lock,
          operation: "stat",
          detail: "pathname changed while taking the lock",
          cause,
        }),
    }),
  )
})
