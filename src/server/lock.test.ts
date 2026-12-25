import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FileSystem from "effect/FileSystem"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as Ref from "effect/Ref"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { withLogLines } from "@efftui/testing/log-lines.ts"

import { acquireStartLock, Pid, StartLockHeld, StartLockTimeout, StartLockUnavailable } from "./lock.ts"

const it = testEffect(BunServices.layer)

const port = 4100

const sessionsIn = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const stateHome = yield* fs.makeTempDirectoryScoped()
  const directory = path.join(stateHome, "efftui", "sessions")

  return { stateHome, directory, lockFile: path.join(directory, `${port}.lock`) }
})

const lockIn = (stateHome: string, timeout = Duration.millis(300)) =>
  acquireStartLock(port).pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({ XDG_STATE_HOME: stateHome })),
    Effect.provideService(StartLockTimeout, timeout),
  )

const holderProcess = Effect.fnUntraced(function* (stateHome: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  const handle = yield* spawner.spawn(
    ChildProcess.make(process.execPath, ["./src/server/fixtures/hold-start-lock.ts", `${port}`], {
      env: { XDG_STATE_HOME: stateHome },
      extendEnv: true,
      forceKillAfter: "5 seconds",
    }),
  )

  yield* handle.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => line === "held"),
    Stream.runHead,
  )

  return handle
})

describe("acquireStartLock", () => {
  it.live("fails naming the holder process while another process holds the lock, and moves nothing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, directory, lockFile } = yield* sessionsIn
      const holder = yield* holderProcess(stateHome)
      const before = yield* fs.stat(lockFile)

      const error = yield* Effect.scoped(lockIn(stateHome)).pipe(Effect.flip)

      const entries = yield* fs.readDirectory(directory)
      const contents = yield* fs.readFileString(lockFile)
      expect(error).toEqual(StartLockHeld.make({ lock: lockFile, holderPid: Option.some(Pid.make(holder.pid)) }))
      expect(error.message).toBe(`The start lock ${lockFile} is held by process ${holder.pid}`)
      expect(Array.sort(entries, Order.String)).toEqual([`${port}.lock`])
      expect(contents).toBe(`${holder.pid}`)
      expect((yield* fs.stat(lockFile)).ino).toEqual(before.ino)
    }),
  )

  it.live("takes over the lock of a holder process that was killed, and retains its file on release", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, directory, lockFile } = yield* sessionsIn
      const holder = yield* holderProcess(stateHome)

      yield* holder.kill({ killSignal: "SIGKILL" })
      yield* holder.exitCode.pipe(Effect.ignore)

      const { result, lines } = yield* withLogLines(
        lockIn(stateHome).pipe(Effect.andThen(fs.readFileString(lockFile)), Effect.scoped),
      )

      const entries = yield* fs.readDirectory(directory)
      expect(result).toBe(`${process.pid}`)
      expect(lines).toEqual([])
      expect(Array.sort(entries, Order.String)).toEqual([`${port}.lock`])
    }),
  )

  for (const contents of ["", "0", "-1", "not a pid"]) {
    it.live(`takes a lock file holding "${contents}" that nobody holds at once`, () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const { stateHome, directory, lockFile } = yield* sessionsIn

        yield* fs.makeDirectory(directory, { recursive: true })
        yield* fs.writeFileString(lockFile, contents)

        const { result, lines } = yield* withLogLines(
          lockIn(stateHome).pipe(Effect.andThen(fs.readFileString(lockFile)), Effect.scoped),
        )

        const entries = yield* fs.readDirectory(directory)
        expect(result).toBe(`${process.pid}`)
        expect(lines).toEqual([])
        expect(Array.sort(entries, Order.String)).toEqual([`${port}.lock`])
      }),
    )
  }

  it.live("a waiting starter takes the lock once its holder releases it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome } = yield* sessionsIn
      const waiting = yield* Deferred.make<void>()

      const observed = FileSystem.FileSystem.of({
        ...fs,
        readFileString: Effect.fn("FileSystem.readFileString")((file: string) =>
          fs.readFileString(file).pipe(Effect.tap(() => Deferred.succeed(waiting, undefined))),
        ),
      })

      const events = yield* Ref.make<ReadonlyArray<string>>([])
      const record = (event: string) => Ref.update(events, Array.append(event))
      const parent = yield* Effect.scope
      const holding = yield* Scope.fork(parent)

      yield* lockIn(stateHome).pipe(Scope.provide(holding))

      const waiter = yield* Effect.scoped(
        lockIn(stateHome, Duration.seconds(5)).pipe(Effect.andThen(record("waiter took the lock"))),
      ).pipe(Effect.provideService(FileSystem.FileSystem, observed), Effect.forkChild)

      yield* Deferred.await(waiting)
      yield* record("holder released").pipe(Effect.andThen(Scope.close(holding, Exit.void)))
      yield* Fiber.join(waiter)

      const order = yield* Ref.get(events)
      expect(order).toEqual(["holder released", "waiter took the lock"])
    }),
  )

  it.live("starts again on the file at the path when the file it locked was externally removed before it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, lockFile } = yield* sessionsIn
      const nextHolderTookTheLock = yield* Deferred.make<void>()
      const parent = yield* Effect.scope
      const nextHolder = yield* Scope.fork(parent)
      const checks = yield* Ref.make(0)

      const path = yield* Path.Path

      const takeNext = lockIn(stateHome).pipe(
        Scope.provide(nextHolder),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.orDie,
      )

      const releasedAndRetakenBeforeTheCheck = FileSystem.FileSystem.of({
        ...fs,
        stat: Effect.fn("FileSystem.stat")((file: string) =>
          Ref.getAndUpdate(checks, (count) => count + 1).pipe(
            Effect.flatMap((count) =>
              count === 0 && file === lockFile
                ? fs
                    .remove(lockFile)
                    .pipe(Effect.andThen(takeNext), Effect.andThen(Deferred.succeed(nextHolderTookTheLock, undefined)))
                : Effect.void,
            ),
            Effect.andThen(fs.stat(file)),
          ),
        ),
      })

      const error = yield* Effect.scoped(lockIn(stateHome)).pipe(
        Effect.provideService(FileSystem.FileSystem, releasedAndRetakenBeforeTheCheck),
        Effect.flip,
      )

      const taken = yield* Deferred.isDone(nextHolderTookTheLock)
      const contents = yield* fs.readFileString(lockFile)
      expect(taken).toBe(true)
      expect(error).toEqual(StartLockHeld.make({ lock: lockFile, holderPid: Option.some(Pid.make(process.pid)) }))
      expect(contents).toBe(`${process.pid}`)

      yield* Scope.close(nextHolder, Exit.void)

      const lockExists = yield* fs.exists(lockFile)
      expect(lockExists).toBe(true)
    }),
  )

  it.live("a holder whose file was replaced at the path leaves the new file and its holder alone on release", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, lockFile } = yield* sessionsIn
      const parent = yield* Effect.scope
      const first = yield* Scope.fork(parent)

      yield* lockIn(stateHome).pipe(Scope.provide(first))
      yield* fs.remove(lockFile)

      const second = yield* Scope.fork(parent)

      yield* lockIn(stateHome).pipe(Scope.provide(second))
      yield* Scope.close(first, Exit.void)

      const contents = yield* fs.readFileString(lockFile)
      const refused = yield* Effect.scoped(lockIn(stateHome)).pipe(Effect.flip)
      expect(contents).toBe(`${process.pid}`)
      expect(refused).toBeInstanceOf(StartLockHeld)

      yield* Scope.close(second, Exit.void)

      const lockExists = yield* fs.exists(lockFile)
      expect(lockExists).toBe(true)
    }),
  )

  it.live("release cannot remove a replacement acquired while its finalization is paused", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, lockFile } = yield* sessionsIn
      const parent = yield* Effect.scope
      const first = yield* Scope.fork(parent)
      const second = yield* Scope.fork(parent)
      const releasing = yield* Deferred.make<void>()
      const resume = yield* Deferred.make<void>()
      const closing = yield* Ref.make(false)
      const before = yield* Ref.make<Option.Option<FileSystem.File.Info>>(Option.none())

      const pausedIdentity = FileSystem.FileSystem.of({
        ...fs,
        stat: Effect.fnUntraced(function* (file: string) {
          const finalizing = yield* Ref.get(closing)
          const saved = yield* Ref.get(before)

          return finalizing && file === lockFile && Option.isSome(saved) ? saved.value : yield* fs.stat(file)
        }),
      })

      yield* lockIn(stateHome).pipe(Scope.provide(first), Effect.provideService(FileSystem.FileSystem, pausedIdentity))
      const checked = yield* fs.stat(lockFile)

      yield* Ref.set(before, Option.some(checked))

      yield* Effect.gen(function* () {
        yield* Scope.addFinalizer(
          first,
          Deferred.succeed(releasing, undefined).pipe(Effect.andThen(Deferred.await(resume))),
        )
        yield* Ref.set(closing, true)

        const release = yield* Scope.close(first, Exit.void).pipe(Effect.forkChild)

        yield* Deferred.await(releasing)
        yield* fs.remove(lockFile)
        yield* lockIn(stateHome).pipe(Scope.provide(second))
        yield* Deferred.succeed(resume, undefined)
        yield* Fiber.join(release)
      }).pipe(Effect.ensuring(Deferred.succeed(resume, undefined)))

      const lockExists = yield* fs.exists(lockFile)
      const refused = yield* Effect.scoped(lockIn(stateHome)).pipe(Effect.flip)
      expect(lockExists).toBe(true)
      expect(refused).toBeInstanceOf(StartLockHeld)

      yield* Scope.close(second, Exit.void)
      yield* Effect.scoped(lockIn(stateHome))

      const contents = yield* fs.readFileString(lockFile)
      expect(contents).toBe(`${process.pid}`)
    }),
  )

  it.live("a stat failure stays typed and closes its acquired descriptor", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, directory, lockFile } = yield* sessionsIn

      yield* fs.makeDirectory(directory, { recursive: true })
      yield* fs.writeFileString(lockFile, "")

      const cause = yield* fs.stat(`${lockFile}/child`).pipe(Effect.flip)

      const faulty = FileSystem.FileSystem.of({ ...fs, stat: Effect.fn("FileSystem.stat")(() => Effect.fail(cause)) })

      const error = yield* Effect.scoped(lockIn(stateHome)).pipe(
        Effect.provideService(FileSystem.FileSystem, faulty),
        Effect.flip,
        Effect.timeout("500 millis"),
      )

      expect(error).toBeInstanceOf(StartLockUnavailable)
      Match.value(error).pipe(
        Match.tag("StartLock.Unavailable", (failure) => {
          expect(failure.operation).toBe("stat")
          expect(failure.cause).toBe(cause)
        }),
        Match.orElse(() => expect.unreachable()),
      )

      yield* Effect.scoped(lockIn(stateHome))

      const contents = yield* fs.readFileString(lockFile)
      expect(contents).toBe(`${process.pid}`)
    }),
  )

  it.live("missing inode metadata is unavailable and does not leave the lock held", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, lockFile } = yield* sessionsIn

      const faulty = FileSystem.FileSystem.of({
        ...fs,
        stat: Effect.fn("FileSystem.stat")((file: string) =>
          fs.stat(file).pipe(Effect.map((info) => ({ ...info, ino: Option.none() }))),
        ),
      })

      const error = yield* Effect.scoped(lockIn(stateHome)).pipe(
        Effect.provideService(FileSystem.FileSystem, faulty),
        Effect.flip,
        Effect.timeout("500 millis"),
      )

      expect(error).toBeInstanceOf(StartLockUnavailable)
      expect(error.message).toContain("inode")

      yield* Effect.scoped(lockIn(stateHome))

      const contents = yield* fs.readFileString(lockFile)
      expect(contents).toBe(`${process.pid}`)
    }),
  )

  it.live("pathname disappearance reaches the configured retry bound and closes each descriptor", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, lockFile } = yield* sessionsIn

      const missing = FileSystem.FileSystem.of({
        ...fs,
        stat: Effect.fn("FileSystem.stat")((file: string) => fs.remove(file).pipe(Effect.andThen(fs.stat(file)))),
      })

      const error = yield* Effect.scoped(lockIn(stateHome, Duration.millis(30))).pipe(
        Effect.provideService(FileSystem.FileSystem, missing),
        Effect.flip,
        Effect.timeout("500 millis"),
      )

      expect(error).toBeInstanceOf(StartLockUnavailable)
      expect(error.message).toContain("changed")

      yield* Effect.scoped(lockIn(stateHome))

      const contents = yield* fs.readFileString(lockFile)
      expect(contents).toBe(`${process.pid}`)
    }),
  )

  it.live("pathname disappearance is cancellable after a failed attempt", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, lockFile } = yield* sessionsIn
      const disappeared = yield* Deferred.make<void>()

      const missing = FileSystem.FileSystem.of({
        ...fs,
        stat: Effect.fn("FileSystem.stat")((file: string) =>
          fs.remove(file).pipe(Effect.andThen(Deferred.succeed(disappeared, undefined)), Effect.andThen(fs.stat(file))),
        ),
      })

      const waiter = yield* Effect.scoped(lockIn(stateHome, Duration.seconds(5))).pipe(
        Effect.provideService(FileSystem.FileSystem, missing),
        Effect.forkChild,
      )

      yield* Deferred.await(disappeared)
      yield* Fiber.interrupt(waiter).pipe(Effect.timeout("500 millis"))

      const exit = yield* Fiber.await(waiter)
      expect(Exit.isFailure(exit)).toBe(true)

      yield* Effect.scoped(lockIn(stateHome))

      const contents = yield* fs.readFileString(lockFile)
      expect(contents).toBe(`${process.pid}`)
    }),
  )

  it.live("a failed body closes a child holding scope before another starter takes the lock", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, lockFile } = yield* sessionsIn

      const failed = yield* Effect.scoped(
        Effect.gen(function* () {
          const parent = yield* Effect.scope
          const holding = yield* Scope.fork(parent)

          yield* lockIn(stateHome).pipe(Scope.provide(holding))

          return yield* Effect.fail("failed before explicit close")
        }),
      ).pipe(Effect.flip)

      expect(failed).toBe("failed before explicit close")

      yield* Effect.scoped(lockIn(stateHome))

      const contents = yield* fs.readFileString(lockFile)
      expect(contents).toBe(`${process.pid}`)
    }),
  )

  for (const mode of ["errno", "load", "open", "write"]) {
    it.live(`preserves the native ${mode} failure detail`, () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

        const handle = yield* spawner.spawn(
          ChildProcess.make(process.execPath, ["./src/server/fixtures/start-lock-fault.ts", mode], {
            stdin: "ignore",
            forceKillAfter: "5 seconds",
          }),
        )

        const printed = yield* handle.stdout.pipe(Stream.decodeText(), Stream.mkString)

        const exitCode = yield* handle.exitCode
        expect(exitCode).toBe(ChildProcessSpawner.ExitCode(0))
        expect(printed.trim()).toBe(
          mode === "errno"
            ? '{"operation":"lock","errno":37,"sameCause":false,"detail":"flock failed with errno 37"}'
            : `{"operation":"${mode}","errno":null,"sameCause":true,"detail":"injected native failure"}`,
        )
      }),
    )
  }
})
