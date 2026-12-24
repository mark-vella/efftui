import { mock } from "bun:test"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Match from "effect/Match"
import * as Predicate from "effect/Predicate"

import { BunRuntime, BunServices } from "@effect/platform-bun"

const mode = process.argv[2]

const ffi = await import("bun:ffi")

const originalDlopen = ffi.dlopen

const nativeFs = await import("node:fs")

const originalOpen = nativeFs.openSync

const originalWrite = nativeFs.writeSync

const cause = new Error("injected native failure")

const errno = new Int32Array([37])

if (mode === "load" || mode === "errno" || mode === "doctor") {
  await mock.module("bun:ffi", () => ({
    ...ffi,
    dlopen: (...args: Parameters<typeof ffi.dlopen>) => {
      if (mode === "doctor") {
        if (args[0] === "libc.so.6" || args[0] === "/usr/lib/libSystem.B.dylib") {
          throw cause
        }

        return originalDlopen(...args)
      }

      if (mode === "load") {
        throw cause
      }

      return {
        symbols: { flock: () => -1, __errno_location: () => ffi.ptr(errno), __error: () => ffi.ptr(errno) },
        close: () => {},
      }
    },
  }))
}

if (mode === "open" || mode === "write") {
  await mock.module("node:fs", () => ({
    ...nativeFs,
    openSync: (...args: Parameters<typeof nativeFs.openSync>) => {
      if (mode === "open") {
        throw cause
      }

      return originalOpen(...args)
    },
    writeSync: (...args: Parameters<typeof nativeFs.writeSync>) => {
      if (args[0] > 2) {
        throw cause
      }

      return originalWrite(...args)
    },
  }))
}

const { acquireStartLock } = await import("@efftui/server/lock.ts")

if (mode === "doctor") {
  const { runCli } = await import("@efftui/app/cli.ts")

  runCli()
} else {
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const stateHome = yield* fs.makeTempDirectoryScoped()

    const error = yield* acquireStartLock(49_102).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({ XDG_STATE_HOME: stateHome })),
      Effect.flip,
    )

    const observed = Match.value(error).pipe(
      Match.tag("StartLock.Unavailable", (failure) => ({
        operation: failure.operation,
        errno: failure.errno ?? null,
        sameCause: failure.cause === cause,
        detail: failure.detail,
      })),
      Match.orElse((failure) => ({ unexpected: Predicate.isError(failure) ? failure.message : "unknown" })),
    )

    yield* Console.log(JSON.stringify(observed))
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), BunRuntime.runMain)
}
