import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FileSystem from "effect/FileSystem"
import * as Path from "effect/Path"
import * as Record from "effect/Record"
import * as Schedule from "effect/Schedule"
import * as Scope from "effect/Scope"

import { BunServices } from "@effect/platform-bun"

export const onDisk = <A, E>(program: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
  Effect.runPromise(program.pipe(Effect.provide(BunServices.layer)))

const directoryHolding = Effect.fnUntraced(function* (files: Record.ReadonlyRecord<string, string>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped()

  yield* Effect.forEach(
    Record.toEntries(files),
    ([file, contents]) => {
      const target = path.join(directory, file)

      return fs
        .makeDirectory(path.dirname(target), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(target, contents)))
    },
    { concurrency: 1, discard: true },
  )

  return directory
})

/** A fresh directory holding `files`, by path within it, removed when `scope` closes. */
export const temporaryDirectory = (files: Record.ReadonlyRecord<string, string> = {}) =>
  onDisk(
    Effect.gen(function* () {
      const scope = yield* Scope.make()

      const directory = yield* directoryHolding(files).pipe(
        Scope.provide(scope),
        Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
      )

      return { path: directory, scope }
    }),
  )

export const readOnceWritten = (file: string) =>
  onDisk(
    FileSystem.FileSystem.use((fs) => fs.readFileString(file)).pipe(
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("")),
      Effect.repeat({ until: (contents) => contents !== "", schedule: Schedule.spaced("20 millis"), times: 100 }),
    ),
  )
