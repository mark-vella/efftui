import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { withLogLines } from "@efftui/testing/log-lines.ts"
import { inSession } from "@efftui/testing/session-api.ts"

import { InstanceId } from "./Api.ts"
import { acquireStartLock, StartLockTimeout } from "./lock.ts"
import * as SessionRecord from "./record.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const record: SessionRecord.SessionRecord = {
  id: InstanceId.make("this-session"),
  version: "1.2.3",
  pid: SessionRecord.Pid.make(process.pid),
  cwd: "/work",
  port: 4100,
  apiUrl: "http://127.0.0.1:41000",
  devtoolsUrl: "ws://localhost:4100",
  password: Redacted.make("secret"),
  log: "/state/efftui/log/tui.log",
}

const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(SessionRecord.SessionRecord))

const deadPid = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const handle = yield* spawner.spawn(ChildProcess.make("true", { forceKillAfter: "5 seconds" }))

  yield* handle.exitCode

  return SessionRecord.Pid.make(handle.pid)
}).pipe(Effect.scoped)

const sessionsIn = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const stateHome = yield* fs.makeTempDirectoryScoped()
  const directory = path.join(stateHome, "efftui", "sessions")

  yield* fs.makeDirectory(directory, { recursive: true })

  return {
    stateHome,
    directory,
    recordFile: path.join(directory, "4100.json"),
    lockFile: path.join(directory, "4100.lock"),
  }
})

const inState =
  (stateHome: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({ XDG_STATE_HOME: stateHome })),
      Effect.provideService(StartLockTimeout, Duration.millis(300)),
    )

const publishIn = (stateHome: string) => SessionRecord.published(record).pipe(inState(stateHome))

describe("published", () => {
  it.live("takes over a start lock left by a process that died, publishes, and retains the lock file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, recordFile, lockFile } = yield* sessionsIn
      const dead = yield* deadPid

      yield* fs.writeFileString(lockFile, `${dead}`)

      const { result, lines } = yield* withLogLines(
        Effect.all({ published: publishIn(stateHome), recorded: fs.exists(recordFile) }, { concurrency: 1 }).pipe(
          Effect.scoped,
        ),
      )

      const lockExists = yield* fs.exists(lockFile)
      expect(result).toEqual({ published: true, recorded: true })
      expect(lockExists).toBe(true)
      expect(lines).toContainEqual(expect.stringContaining('message="Session record written"'))
    }),
  )

  it.live("respects a start lock another starter holds: it waits, then publishes nothing and leaves the lock", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, recordFile, lockFile } = yield* sessionsIn
      const parent = yield* Effect.scope
      const holding = yield* Scope.fork(parent)

      yield* acquireStartLock(record.port).pipe(inState(stateHome), Scope.provide(holding))

      const { result, lines } = yield* withLogLines(publishIn(stateHome).pipe(Effect.scoped))

      const lockContents = yield* fs.readFileString(lockFile)
      const recordExists = yield* fs.exists(recordFile)
      expect(result).toBe(false)
      expect(lockContents).toBe(`${process.pid}`)
      expect(recordExists).toBe(false)
      expect(lines).toContainEqual(
        expect.stringContaining(
          `message="Session record not published" message="StartLock.Held: The start lock ${lockFile} is held by process ${process.pid}. Retry once it has finished"`,
        ),
      )

      yield* Scope.close(holding, Exit.void)

      const lockExists = yield* fs.exists(lockFile)
      expect(lockExists).toBe(true)
    }),
  )

  it.live("sweeps this port's crash leftovers older than a second once it holds the lock, and keeps the rest", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, directory } = yield* sessionsIn
      const now = yield* DateTime.now
      const minuteAgo = now.pipe(DateTime.subtract({ minutes: 1 }), DateTime.toDate)
      const unfinishedRecord = yield* encodeRecord({ ...record, id: InstanceId.make("crashed") })

      yield* Effect.forEach(
        [
          ["4100.json.crashed.tmp", unfinishedRecord, minuteAgo],
          ["4100.json.starting.tmp", unfinishedRecord, DateTime.toDate(now)],
          ["4101.json.crashed.tmp", unfinishedRecord, minuteAgo],
        ] as const,
        ([name, contents, modified]) =>
          fs
            .writeFileString(`${directory}/${name}`, contents, { mode: 0o600 })
            .pipe(Effect.andThen(fs.utimes(`${directory}/${name}`, modified, modified))),
        { concurrency: 1, discard: true },
      )

      const result = yield* Effect.scoped(publishIn(stateHome))

      const entries = yield* fs.readDirectory(directory)
      expect(result).toBe(true)
      expect(Array.sort(entries, Order.String)).toEqual([
        "4100.json.starting.tmp",
        "4100.lock",
        "4101.json.crashed.tmp",
      ])
    }),
  )

  it.live("replaces a record whose process is dead, and removes its own record when its scope closes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, recordFile, lockFile } = yield* sessionsIn
      const dead = yield* deadPid

      const deadRecord = yield* encodeRecord({ ...record, id: InstanceId.make("gone"), pid: dead })

      yield* fs.writeFileString(recordFile, deadRecord)

      const ownRecord = yield* encodeRecord(record)

      const whilePublished = yield* publishIn(stateHome).pipe(
        Effect.andThen(fs.readFileString(recordFile)),
        Effect.scoped,
      )

      const recordExists = yield* fs.exists(recordFile)
      const lockExists = yield* fs.exists(lockFile)
      expect(whilePublished).toBe(ownRecord)
      expect(recordExists).toBe(false)
      expect(lockExists).toBe(true)
    }),
  )

  it.live("keeps an authenticated answering incumbent even when it shares this pid and ingest is stopped", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, recordFile } = yield* sessionsIn

      yield* inSession(
        Effect.gen(function* () {
          const before = yield* fs.readFileString(recordFile)
          const written = yield* publishIn(stateHome)

          const after = yield* fs.readFileString(recordFile)
          expect(written).toBe(false)
          expect(after).toBe(before)
        }),
        { settings: { server: { port: 4100 } }, environment: { XDG_STATE_HOME: stateHome } },
      )
    }),
  )

  it.live("leaves a record it cannot read in place and publishes nothing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, recordFile } = yield* sessionsIn
      const dead = yield* deadPid
      const unreadable = yield* encodeRecord({ ...record, id: InstanceId.make("unreadable"), pid: dead })

      yield* fs.writeFileString(recordFile, unreadable, { mode: 0o000 })

      const { result, lines } = yield* withLogLines(publishIn(stateHome).pipe(Effect.scoped))

      yield* fs.chmod(recordFile, 0o600)

      const contents = yield* fs.readFileString(recordFile)
      expect(result).toBe(false)
      expect(contents).toBe(unreadable)
      expect(lines).toContainEqual(expect.stringContaining('message="Session record not published"'))
    }),
  )

  it.live("leaves a record another process wrote over its own when its scope closes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, recordFile } = yield* sessionsIn

      const replacement = yield* encodeRecord({
        ...record,
        id: InstanceId.make("newer"),
        pid: SessionRecord.Pid.make(1),
        apiUrl: "http://127.0.0.1:42000",
      })

      yield* publishIn(stateHome).pipe(Effect.andThen(fs.writeFileString(recordFile, replacement)), Effect.scoped)

      const contents = yield* fs.readFileString(recordFile)
      expect(contents).toBe(replacement)
    }),
  )
})

describe("isAlive", () => {
  it.live("is true for this process and for init, and false for a process that has exited", () =>
    Effect.gen(function* () {
      const dead = yield* deadPid

      const alive = yield* Effect.all(
        [
          SessionRecord.isAlive(SessionRecord.Pid.make(process.pid)),
          SessionRecord.isAlive(SessionRecord.Pid.make(1)),
          SessionRecord.isAlive(dead),
        ],
        {
          concurrency: 1,
        },
      )

      expect(alive).toEqual([true, true, false])
    }),
  )
})
