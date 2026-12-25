import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Path from "effect/Path"
import * as Record from "effect/Record"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"

const it = testEffect(BunServices.layer)

const buildBudget = Duration.toMillis(Duration.seconds(15))

type ImportGraph = Record.ReadonlyRecord<string, ReadonlyArray<string>>

const staticImportGraph = Effect.fnUntraced(function* (entry: string) {
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, "..", "..")
  const fromRoot = (module: string) => path.relative(root, path.resolve(module))

  const build = yield* Effect.promise(() =>
    Bun.build({ entrypoints: [path.join(root, entry)], target: "bun", metafile: true, external: ["@opentui/*"] }),
  )

  const metafile = yield* Effect.fromNullishOr(build.metafile)

  return Record.mapEntries(metafile.inputs, (input, module): [string, ReadonlyArray<string>] => [
    fromRoot(module),
    Function.pipe(
      input.imports,
      Array.filter((imported) => imported.kind !== "dynamic-import"),
      Array.map((imported) => (imported.external === true ? imported.path : fromRoot(imported.path))),
    ),
  ])
})

const reachesTui = (module: string) =>
  module.startsWith("@opentui/") || module.includes("@effect/ui-opentui/") || module === "src/app/run-tui.ts"

const serverModules = [
  "src/devtools/clients.ts",
  "src/metrics/poller.ts",
  "src/config/SessionConfig.ts",
  "src/config/config-file.ts",
  "src/debugger/DebugAuthority.ts",
  "src/debugger/CurrentSession.ts",
  "src/debugger/EffectDebugger.ts",
  "src/debugger/InspectorClient.ts",
]

const reachesServer = (module: string) =>
  Array.contains(serverModules, module) || module.includes("@effect/platform-bun/")

const leakChains = (graph: ImportGraph, entry: string, isLeak: (module: string) => boolean) => {
  const reached = new Set([entry])
  const queue: Array<Array.NonEmptyReadonlyArray<string>> = [[entry]]
  const leaks: Array<ReadonlyArray<string>> = []

  for (const chain of queue) {
    for (const module of graph[Array.lastNonEmpty(chain)] ?? []) {
      if (reached.has(module)) {
        continue
      }

      reached.add(module)

      if (isLeak(module)) {
        leaks.push([...chain, module])
      } else {
        queue.push([...chain, module])
      }
    }
  }

  return leaks
}

describe("the headless import graph", () => {
  for (const entry of [
    "src/index.tsx",
    "src/config/SessionConfig.ts",
    "src/server/Api.ts",
    "src/server/SessionServer.ts",
    "src/cli/events/command.ts",
    "src/cli/events/follow.ts",
    "src/cli/commands.ts",
    "src/cli/agent.ts",
    "src/serve/serve.ts",
  ]) {
    it.live(
      `${entry} reaches neither @opentui nor the TUI program except through a dynamic import`,
      () =>
        Effect.gen(function* () {
          const graph = yield* staticImportGraph(entry)

          expect(Record.has(graph, entry)).toBe(true)
          expect(leakChains(graph, entry, reachesTui)).toEqual([])
        }),
      buildBudget,
    )
  }
})

describe("the session API contract", () => {
  it.live(
    "src/server/Api.ts reaches no server implementation and no Bun platform module",
    () =>
      Effect.gen(function* () {
        const graph = yield* staticImportGraph("src/server/Api.ts")

        expect(Record.has(graph, "src/server/Api.ts")).toBe(true)
        expect(leakChains(graph, "src/server/Api.ts", reachesServer)).toEqual([])
      }),
    buildBudget,
  )
})

describe("the agent CLI implementation boundary", () => {
  for (const entry of [
    "src/cli/events/command.ts",
    "src/cli/events/follow.ts",
    "src/cli/commands.ts",
    "src/cli/agent.ts",
  ]) {
    it.live(
      `${entry} reaches no devtools, metrics or debugger implementation`,
      () =>
        Effect.gen(function* () {
          const graph = yield* staticImportGraph(entry)

          expect(
            leakChains(graph, entry, (module) =>
              Array.contains(
                ["src/devtools/clients.ts", "src/metrics/poller.ts", "src/debugger/DebugAuthority.ts"],
                module,
              ),
            ),
          ).toEqual([])
        }),
      buildBudget,
    )
  }
})
