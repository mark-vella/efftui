import { mock } from "bun:test"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"

import { BunRuntime, BunServices } from "@effect/platform-bun"

const mode = process.argv[2]

const ffi = await import("bun:ffi")

const originalDlopen = ffi.dlopen

const nativeFs = await import("node:fs")

const originalWrite = nativeFs.writeSync

const cause = new Error("injected native failure")

const errno = new Int32Array([37])

const encodeReport = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

const fail = () => {
  throw cause
}

const faultyFfi = Match.value(mode).pipe(
  Match.when("load", () => ({ dlopen: fail })),
  Match.when("errno", () => ({
    dlopen: () => ({
      symbols: { flock: () => -1, __errno_location: () => ffi.ptr(errno), __error: () => ffi.ptr(errno) },
      close: () => {},
    }),
  })),
  Match.when("doctor", () => ({
    dlopen: (...args: Parameters<typeof ffi.dlopen>) =>
      args[0] === "libc.so.6" || args[0] === "/usr/lib/libSystem.B.dylib" ? fail() : originalDlopen(...args),
  })),
  Match.option,
  Option.getOrUndefined,
)

if (faultyFfi !== undefined) {
  await mock.module("bun:ffi", () => ({ ...ffi, ...faultyFfi }))
}

const faultyFs = Match.value(mode).pipe(
  Match.when("open", () => ({ openSync: fail })),
  Match.when("write", () => ({
    writeSync: (...args: Parameters<typeof nativeFs.writeSync>) => (args[0] > 2 ? fail() : originalWrite(...args)),
  })),
  Match.option,
  Option.getOrUndefined,
)

if (faultyFs !== undefined) {
  await mock.module("node:fs", () => ({ ...nativeFs, ...faultyFs }))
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

    const report = yield* encodeReport(observed)

    yield* Console.log(report)
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), BunRuntime.runMain)
}
