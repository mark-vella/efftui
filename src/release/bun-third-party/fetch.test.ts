import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import type * as PlatformError from "effect/PlatformError"
import type * as Scope from "effect/Scope"
import * as String from "effect/String"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunServices } from "@effect/platform-bun"
import type { CommandFailed } from "@efftui/release/error.ts"
import { runForStdout } from "@efftui/release/process.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { ChecksumMismatch } from "./error.ts"
import { checkout, fetchCommit } from "./fetch.ts"
import { scanTree } from "./scan.ts"

const it = testEffect(BunServices.layer)

const git = (args: ReadonlyArray<string>) =>
  runForStdout(
    ChildProcess.make("git", ["-c", "user.name=efftui", "-c", "user.email=efftui@example.com", ...args], {
      forceKillAfter: "5 seconds",
    }),
    "git",
  )

const licence = "/* SPDX-License-Identifier: MIT */\n"

const commitFile = Effect.fnUntraced(function* (repository: string, text: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  yield* fs.writeFileString(path.join(repository, "mit.c"), text)
  yield* git(["-C", repository, "add", "mit.c"])
  yield* git(["-C", repository, "commit", "-q", "-m", text])

  return yield* git(["-C", repository, "rev-parse", "HEAD"]).pipe(Effect.map(String.trim))
})

const enclosed = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const upstream = yield* fs.makeTempDirectoryScoped()
  const outer = yield* fs.makeTempDirectoryScoped()

  yield* git(["init", "-q", upstream])

  const first = yield* commitFile(upstream, "first\n")
  const commit = yield* commitFile(upstream, licence)

  yield* git(["clone", "-q", upstream, outer])

  const cache = path.join(outer, "cache")
  const config = path.join(outer, ".git", "config")

  const original = yield* fs.readFileString(config)

  return {
    upstream,
    first,
    commit,
    cache,
    cached: path.join(cache, "git"),
    config,
    original,
  }
})

type Enclosed = Effect.Success<typeof enclosed>

type Services = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope

type Failure = CommandFailed | ChecksumMismatch | PlatformError.PlatformError

type Observation = {
  readonly [key: string]: string | number | boolean | ReadonlyArray<string> | Option.Option<string> | Failure
}

type Row = {
  readonly name: string
  readonly observe: (setup: Enclosed) => Effect.Effect<Observation, Failure, Services>
  readonly expected: (setup: Enclosed) => Observation
}

type Spawn = ChildProcessSpawner.ChildProcessSpawner["Service"]["spawn"]

const spawning = (wrap: (command: ChildProcess.StandardCommand, spawn: Spawn) => ReturnType<Spawn>) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const spawn: Spawn = (command) => spawner.spawn(command)

      return ChildProcessSpawner.make((command) =>
        ChildProcess.isStandardCommand(command) ? wrap(command, spawn) : spawn(command),
      )
    }),
  )

const holdingRemoteAdd = (reached: Deferred.Deferred<void>, hold: Effect.Effect<void>) =>
  spawning((command, spawn) =>
    Array.contains(command.args, "remote") && Array.contains(command.args, "add")
      ? Deferred.succeed(reached, undefined).pipe(Effect.andThen(hold), Effect.andThen(spawn(command)))
      : spawn(command),
  )

const answering = (requested: string, delivered: string) =>
  spawning((command, spawn) =>
    spawn(
      Array.contains(command.args, "fetch")
        ? ChildProcess.make(
            command.command,
            Array.map(command.args, (arg) => (arg === requested ? delivered : arg)),
          )
        : command,
    ),
  )

const listing = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem
  const entries = yield* fs.readDirectory(directory)

  return Array.sort(entries, String.Order)
})

const fetched = (setup: Enclosed) => fetchCommit(setup.cache, { url: setup.upstream, ref: setup.commit })

const cachedRepository = Effect.fnUntraced(function* (setup: Enclosed) {
  const path = yield* Path.Path

  yield* fetched(setup)

  const [name = ""] = yield* listing(setup.cached)

  return path.join(setup.cached, name)
})

const replacedRepository = Effect.fnUntraced(function* (setup: Enclosed) {
  const fs = yield* FileSystem.FileSystem
  const repository = yield* cachedRepository(setup)

  yield* fs.remove(repository, { recursive: true })
  yield* fs.makeDirectory(repository)

  return repository
})

const initialisedRepository = Effect.fnUntraced(function* (setup: Enclosed) {
  const repository = yield* replacedRepository(setup)

  yield* git(["init", "-q", "--bare", repository])

  return repository
})

const interruptedCreation = Effect.fnUntraced(function* (setup: Enclosed) {
  const reached = yield* Deferred.make<void>()
  const creation = yield* Effect.forkChild(fetched(setup).pipe(Effect.provide(holdingRemoteAdd(reached, Effect.never))))

  yield* Deferred.await(reached)

  const during = yield* listing(setup.cached)

  return { creation, during }
})

const inspected = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  const files = yield* listing(directory)
  const maybeText = yield* Effect.option(fs.readFileString(path.join(directory, "mit.c")))

  const maybeHead = yield* git(["--git-dir", path.join(directory, ".git"), "rev-parse", "HEAD"]).pipe(
    Effect.map(String.trim),
    Effect.option,
  )

  return { files, text: maybeText, head: maybeHead }
})

const recheckedOut = (spoil: (directory: string, setup: Enclosed) => Effect.Effect<void, Failure, Services>) =>
  Effect.fnUntraced(function* (setup: Enclosed) {
    const directory = yield* checkout(setup.cache, { url: setup.upstream, commit: setup.commit })

    yield* spoil(directory, setup)

    const reused = yield* checkout(setup.cache, { url: setup.upstream, commit: setup.commit })

    return yield* inspected(reused)
  })

const checkedOutAtCommit = (setup: Enclosed) => ({
  files: [".git", "mit.c"],
  text: Option.some(licence),
  head: Option.some(setup.commit),
})

const atCommit = (setup: Enclosed) => ({ fetched: setup.commit })

const sameNames = Array.makeEquivalence(String.Equivalence)

const rows: ReadonlyArray<Row> = [
  {
    name: "A1 create a fresh cache repository",
    observe: (setup) => Effect.map(fetched(setup), (commit) => ({ fetched: commit })),
    expected: atCommit,
  },
  {
    name: "A2 reuse a valid cache repository without recreating it",
    observe: Effect.fnUntraced(function* (setup: Enclosed) {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = yield* cachedRepository(setup)

      yield* fs.writeFileString(path.join(repository, "sentinel"), "kept\n")

      const commit = yield* fetched(setup)
      const sentinel = yield* fs.readFileString(path.join(repository, "sentinel"))

      return { fetched: commit, sentinel }
    }),
    expected: (setup) => ({ fetched: setup.commit, sentinel: "kept\n" }),
  },
  {
    name: "A3 recover an empty directory at the cache path",
    observe: Effect.fnUntraced(function* (setup: Enclosed) {
      yield* replacedRepository(setup)

      return yield* fetched(setup).pipe(Effect.map((commit) => ({ fetched: commit })))
    }),
    expected: atCommit,
  },
  {
    name: "A4 recover a cache repository holding only HEAD",
    observe: Effect.fnUntraced(function* (setup: Enclosed) {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = yield* replacedRepository(setup)

      yield* fs.writeFileString(path.join(repository, "HEAD"), "ref: refs/heads/main\n")

      return yield* fetched(setup).pipe(Effect.map((commit) => ({ fetched: commit })))
    }),
    expected: atCommit,
  },
  {
    name: "A5 recover a cache repository initialised without a remote",
    observe: Effect.fnUntraced(function* (setup: Enclosed) {
      yield* initialisedRepository(setup)

      return yield* fetched(setup).pipe(Effect.map((commit) => ({ fetched: commit })))
    }),
    expected: atCommit,
  },
  {
    name: "A6 recover a cache repository whose remote names another URL",
    observe: Effect.fnUntraced(function* (setup: Enclosed) {
      const path = yield* Path.Path
      const repository = yield* initialisedRepository(setup)

      yield* git(["--git-dir", repository, "remote", "add", "origin", path.join(setup.upstream, "elsewhere")])

      return yield* fetched(setup).pipe(Effect.map((commit) => ({ fetched: commit })))
    }),
    expected: atCommit,
  },
  {
    name: "A6 recover a cache repository whose only remote section a failed fetch wrote",
    observe: Effect.fnUntraced(function* (setup: Enclosed) {
      const repository = yield* initialisedRepository(setup)

      const seed = yield* Effect.exit(
        git(["--git-dir", repository, "fetch", "-q", "--depth", "1", "--filter=tree:0", "origin", setup.commit]),
      )

      const commit = yield* fetched(setup)

      return { seedFailed: Exit.isFailure(seed), fetched: commit }
    }),
    expected: (setup) => ({ seedFailed: true, fetched: setup.commit }),
  },
  {
    name: "A7 ignore a stale directory a killed creation left beside the cache path",
    observe: Effect.fnUntraced(function* (setup: Enclosed) {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { creation, during } = yield* interruptedCreation(setup)
      const stale = path.join(setup.cached, "stale")

      yield* Effect.forEach(during, (name) => fs.copy(path.join(setup.cached, name), path.join(stale, name)), {
        concurrency: 1,
      })
      yield* Fiber.interrupt(creation)

      const before = yield* listing(stale)
      const commit = yield* fetched(setup)

      const after = yield* listing(stale)

      return {
        fetched: commit,
        stale: Array.isReadonlyArrayNonEmpty(before) && sameNames(before, after),
      }
    }),
    expected: (setup) => ({ fetched: setup.commit, stale: true }),
  },
  {
    name: "A8 leave nothing at the cache path when creation is interrupted, and create it on the next call",
    observe: Effect.fnUntraced(function* (setup: Enclosed) {
      const { creation } = yield* interruptedCreation(setup)

      yield* Fiber.interrupt(creation)

      const left = yield* listing(setup.cached)
      const commit = yield* fetched(setup)

      return { left, fetched: commit }
    }),
    expected: (setup) => ({ left: [], fetched: setup.commit }),
  },
  {
    name: "A1 converge when another call creates the cache repository during a creation",
    observe: Effect.fnUntraced(function* (setup: Enclosed) {
      const reached = yield* Deferred.make<void>()
      const proceed = yield* Deferred.make<void>()

      const held = yield* Effect.forkChild(
        fetched(setup).pipe(Effect.provide(holdingRemoteAdd(reached, Deferred.await(proceed)))),
      )

      yield* Deferred.await(reached)

      const other = yield* fetched(setup)

      yield* Deferred.succeed(proceed, undefined)

      const first = yield* Fiber.join(held)

      const entries = yield* listing(setup.cached)

      return { first, other, entries: entries.length }
    }),
    expected: (setup) => ({ first: setup.commit, other: setup.commit, entries: 1 }),
  },
  {
    name: "P1 fail when the fetched object is not the pinned commit",
    observe: (setup) =>
      fetched(setup).pipe(
        Effect.provide(answering(setup.commit, setup.first)),
        Effect.match({ onFailure: (failure) => ({ failure }), onSuccess: (commit) => ({ fetched: commit }) }),
      ),
    expected: (setup) => ({
      failure: ChecksumMismatch.make({
        source: `${setup.upstream}@${setup.commit}`,
        expected: setup.commit,
        actual: setup.first,
      }),
    }),
  },
  {
    name: "C1 recreate a checkout emptied in place",
    observe: recheckedOut(
      Effect.fnUntraced(function* (directory: string) {
        const fs = yield* FileSystem.FileSystem

        yield* fs.remove(directory, { recursive: true })
        yield* fs.makeDirectory(directory)
      }),
    ),
    expected: checkedOutAtCommit,
  },
  {
    name: "C1 recreate a checkout without its .git",
    observe: recheckedOut(
      Effect.fnUntraced(function* (directory: string) {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path

        yield* fs.remove(path.join(directory, ".git"), { recursive: true })
      }),
    ),
    expected: checkedOutAtCommit,
  },
  {
    name: "C1 recreate a checkout with an edited tracked file",
    observe: recheckedOut(
      Effect.fnUntraced(function* (directory: string) {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path

        yield* fs.writeFileString(path.join(directory, "mit.c"), "/* SPDX-License-Identifier: GPL-2.0-only */\n")
      }),
    ),
    expected: checkedOutAtCommit,
  },
  {
    name: "C1 recreate a checkout at another commit",
    observe: recheckedOut(
      Effect.fnUntraced(function* (directory: string, setup: Enclosed) {
        const path = yield* Path.Path
        const repository = ["--git-dir", path.join(directory, ".git"), "--work-tree", directory]

        yield* git([...repository, "fetch", "-q", "--depth", "1", "origin", setup.first])
        yield* git([...repository, "checkout", "-q", "--detach", setup.first])
      }),
    ),
    expected: checkedOutAtCommit,
  },
]

describe("Bun runtime source caches inside another repository", () => {
  for (const row of rows) {
    it.live(
      row.name,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const setup = yield* enclosed
          const observed = yield* row.observe(setup)
          const config = yield* fs.readFileString(setup.config)

          expect({ observed, config }).toEqual({
            observed: row.expected(setup),
            config: setup.original,
          })
        }),
      20_000,
    )
  }
})

describe("Bun runtime source checkouts", () => {
  it.live("scan a reused checkout as its pinned commit after a tracked file in it was edited", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const upstream = yield* fs.makeTempDirectoryScoped()
      const cache = yield* fs.makeTempDirectoryScoped()

      yield* git(["init", "-q", upstream])

      const commit = yield* commitFile(upstream, licence)
      const directory = yield* checkout(cache, { url: upstream, commit })

      yield* fs.writeFileString(path.join(directory, "mit.c"), "/* SPDX-License-Identifier: GPL-2.0-only */\n")

      const reused = yield* checkout(cache, { url: upstream, commit })
      const scanned = yield* scanTree({ tree: "planted", source: upstream, directory: reused, mode: "tracked" })

      expect({ hits: scanned.hits, licences: scanned.licences }).toEqual({
        hits: [],
        licences: [{ path: "mit.c", expression: "MIT */" }],
      })
    }),
  )
})
