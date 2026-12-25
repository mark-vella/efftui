import { expect } from "bun:test"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Option from "effect/Option"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { ensureHome } from "@efftui/testing/ensure-session.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import { stateFile } from "@efftui/testing/serve-process.ts"

import { InstanceId } from "./Api.ts"
import { StateUnavailable } from "./ensure.ts"
import { Pid } from "./record.ts"
import * as StopOutcome from "./stop-outcome.ts"

const it = testEffect(BunServices.layer)

for (const variant of ["Completed", "Failed"] as const) {
  for (const { field, other } of [
    { field: "port", other: { port: 1 } },
    { field: "id", other: { id: InstanceId.make("foreign") } },
    { field: "pid", other: { pid: Pid.make(12_346) } },
  ]) {
    it.live(`a ${variant} outcome with another ${field} is refused and retained`, () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const port = yield* freePort
        const { home, within } = yield* ensureHome(port)
        const session = { port, id: InstanceId.make("current"), pid: Pid.make(12_345) }
        const foreign = { ...session, ...other }
        const file = stateFile(home, "sessions", `${port}.current.stop.json`)

        const failure = StopOutcome.SessionStopFailed.make({
          ...foreign,
          kind: "WriteFailed",
          reason: "foreign export",
        })

        const outcome =
          variant === "Completed"
            ? StopOutcome.StopOutcome.cases.Completed.make(foreign)
            : StopOutcome.StopOutcome.cases.Failed.make({ ...foreign, failure })

        yield* fs.makeDirectory(stateFile(home, "sessions"), { recursive: true })
        yield* within(StopOutcome.writeStopOutcome(session, outcome))

        const encoded = yield* fs.readFileString(file)
        const error = yield* within(StopOutcome.takeStopOutcome(session)).pipe(Effect.flip)

        const retained = yield* fs.readFileString(file)
        expect(error).toBeInstanceOf(StateUnavailable)
        expect(retained).toBe(encoded)
      }),
    )
  }
}

it.live("a Failed outcome cannot carry an export failure from another session", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const port = yield* freePort
    const { home, within } = yield* ensureHome(port)
    const session = { port, id: InstanceId.make("current"), pid: Pid.make(12_345) }

    const failure = StopOutcome.SessionStopFailed.make({
      ...session,
      id: InstanceId.make("foreign"),
      kind: "WriteFailed",
      reason: "foreign export",
    })

    const file = stateFile(home, "sessions", `${port}.current.stop.json`)

    yield* fs.makeDirectory(stateFile(home, "sessions"), { recursive: true })
    yield* within(
      StopOutcome.writeStopOutcome(session, StopOutcome.StopOutcome.cases.Failed.make({ ...session, failure })),
    )

    const encoded = yield* fs.readFileString(file)
    const error = yield* within(StopOutcome.takeStopOutcome(session)).pipe(Effect.flip)

    const retained = yield* fs.readFileString(file)
    expect(error).toBeInstanceOf(StateUnavailable)
    expect(retained).toBe(encoded)
  }),
)

it.live("a corrupt outcome is a typed state failure and stays on disk", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const port = yield* freePort
    const { home, within } = yield* ensureHome(port)
    const session = { port, id: InstanceId.make("current"), pid: Pid.make(12_345) }
    const file = stateFile(home, "sessions", `${port}.current.stop.json`)

    yield* fs.makeDirectory(stateFile(home, "sessions"), { recursive: true })
    yield* fs.writeFileString(file, "corrupt")

    const error = yield* within(StopOutcome.takeStopOutcome(session)).pipe(Effect.flip)

    const retained = yield* fs.readFileString(file)
    expect(error).toBeInstanceOf(StateUnavailable)
    expect(retained).toBe("corrupt")
  }),
)

it.live("matching outcomes are private, atomic, consumed once and leave another instance intact", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const port = yield* freePort
    const { home, within } = yield* ensureHome(port)
    const session = { port, id: InstanceId.make("current"), pid: Pid.make(12_345) }
    const other = { ...session, id: InstanceId.make("other") }
    const file = stateFile(home, "sessions", `${port}.current.stop.json`)
    const foreign = stateFile(home, "sessions", `${port}.other.stop.json`)

    yield* fs.makeDirectory(stateFile(home, "sessions"), { recursive: true })
    yield* within(StopOutcome.writeStopOutcome(other, StopOutcome.StopOutcome.cases.Completed.make(other)))
    yield* within(StopOutcome.writeStopOutcome(session, StopOutcome.StopOutcome.cases.Completed.make(session)))

    const encoded = yield* fs.readFileString(file)

    const written = yield* fs.stat(file)
    const temporaryExists = yield* fs.exists(`${file}.tmp`)
    const maybeCompleted = yield* within(StopOutcome.takeStopOutcome(session))
    const existsOnceTaken = yield* fs.exists(file)
    const foreignExists = yield* fs.exists(foreign)
    const maybeTakenAgain = yield* within(StopOutcome.takeStopOutcome(session))
    expect(encoded).toContain(`"port":${port}`)
    expect(encoded).toContain('"id":"current"')
    expect(encoded).toContain('"pid":12345')
    expect(written.mode & 0o777).toBe(0o600)
    expect(temporaryExists).toBe(false)
    expect(maybeCompleted).toEqual(Option.some(StopOutcome.StopOutcome.cases.Completed.make(session)))
    expect(existsOnceTaken).toBe(false)
    expect(foreignExists).toBe(true)
    expect(maybeTakenAgain).toEqual(Option.none())

    const failure = StopOutcome.SessionStopFailed.make({ ...session, kind: "WriteFailed", reason: "denied export" })

    yield* within(
      StopOutcome.writeStopOutcome(session, StopOutcome.StopOutcome.cases.Failed.make({ ...session, failure })),
    )

    const maybeFailed = yield* within(StopOutcome.takeStopOutcome(session))
    const existsOnceFailedTaken = yield* fs.exists(file)
    expect(maybeFailed).toEqual(Option.some(StopOutcome.StopOutcome.cases.Failed.make({ ...session, failure })))
    expect(existsOnceFailedTaken).toBe(false)
  }),
)
