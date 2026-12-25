import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { fileURLToPath } from "node:url"

import { InspectorUrl } from "@efftui/debugger/InspectorClient.ts"

export type InspectorRuntime = "node" | "bun"

export const debuggeeTestTimeout = 10_000

/** The key of the `Greeter` service that `fixture` provides, which the debuggee lists its context by. */
export const greeterKeyIn = (fixture: "pausing-program" | "defect-program") =>
  `@markvella/efftui/debugger/fixtures/${fixture}/Greeter`

const inspectFlags: Record<InspectorRuntime, ReadonlyArray<string>> = {
  node: ["node", "--inspect=127.0.0.1:0"],
  bun: ["bun", "--inspect=127.0.0.1:0/efftui"],
}

const fixturePath = (fixture: string) => fileURLToPath(new URL(`./${fixture}`, import.meta.url))

const inspectorUrlIn = (line: string) => /ws:\/\/\S+/.exec(line)?.[0]

const terminate = (debuggee: Bun.Subprocess) =>
  Effect.promise(() => {
    debuggee.kill()

    return debuggee.exited
  }).pipe(Effect.asVoid)

export const spawnInspectable = Effect.fnUntraced(function* (runtime: InspectorRuntime, fixture: string) {
  const child = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.spawn([...inspectFlags[runtime], fixturePath(fixture)], { stdin: "pipe", stdout: "ignore", stderr: "pipe" }),
    ),
    terminate,
  )

  const announced = yield* Stream.fromReadableStream({
    evaluate: () => child.stderr,
    onError: (cause) => new Error("could not read the inspectable process output", { cause }),
    releaseLockOnEnd: true,
  }).pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.map(inspectorUrlIn),
    Stream.filter(Predicate.isString),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.timeout("5 seconds"),
    Effect.orDie,
  )

  const url = yield* Function.pipe(announced, Schema.decodeEffect(InspectorUrl), Effect.orDie)

  return { url, terminate: terminate(child) }
})
