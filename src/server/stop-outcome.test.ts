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
import { SessionStopFailed, StopOutcome, takeStopOutcome, writeStopOutcome } from "./stop-outcome.ts"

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

        const failure = SessionStopFailed.make({ ...foreign, kind: "WriteFailed", reason: "foreign export" })

        const outcome =
          variant === "Completed"
            ? StopOutcome.cases.Completed.make(foreign)
            : StopOutcome.cases.Failed.make({ ...foreign, failure })

        yield* fs.makeDirectory(stateFile(home, "sessions"), { recursive: true })
        yield* within(writeStopOutcome(session, outcome))

        const encoded = yield* fs.readFileString(file)
        const error = yield* within(takeStopOutcome(session)).pipe(Effect.flip)

        expect(error).toBeInstanceOf(StateUnavailable)
        expect(yield* fs.readFileString(file)).toBe(encoded)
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

    const failure = SessionStopFailed.make({
      ...session,
      id: InstanceId.make("foreign"),
      kind: "WriteFailed",
      reason: "foreign export",
    })

    const file = stateFile(home, "sessions", `${port}.current.stop.json`)

    yield* fs.makeDirectory(stateFile(home, "sessions"), { recursive: true })
    yield* within(writeStopOutcome(session, StopOutcome.cases.Failed.make({ ...session, failure })))

    const encoded = yield* fs.readFileString(file)
    const error = yield* within(takeStopOutcome(session)).pipe(Effect.flip)

    expect(error).toBeInstanceOf(StateUnavailable)
    expect(yield* fs.readFileString(file)).toBe(encoded)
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

    const error = yield* within(takeStopOutcome(session)).pipe(Effect.flip)

    expect(error).toBeInstanceOf(StateUnavailable)
    expect(yield* fs.readFileString(file)).toBe("corrupt")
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
    yield* within(writeStopOutcome(other, StopOutcome.cases.Completed.make(other)))
    yield* within(writeStopOutcome(session, StopOutcome.cases.Completed.make(session)))

    const encoded = yield* fs.readFileString(file)

    expect(encoded).toContain(`"port":${port}`)
    expect(encoded).toContain('"id":"current"')
    expect(encoded).toContain('"pid":12345')
    expect((yield* fs.stat(file)).mode & 0o777).toBe(0o600)
    expect(yield* fs.exists(`${file}.tmp`)).toBe(false)
    expect(yield* within(takeStopOutcome(session))).toEqual(Option.some(StopOutcome.cases.Completed.make(session)))
    expect(yield* fs.exists(file)).toBe(false)
    expect(yield* fs.exists(foreign)).toBe(true)
    expect(yield* within(takeStopOutcome(session))).toEqual(Option.none())

    const failure = SessionStopFailed.make({ ...session, kind: "WriteFailed", reason: "denied export" })

    yield* within(writeStopOutcome(session, StopOutcome.cases.Failed.make({ ...session, failure })))

    expect(yield* within(takeStopOutcome(session))).toEqual(
      Option.some(StopOutcome.cases.Failed.make({ ...session, failure })),
    )
    expect(yield* fs.exists(file)).toBe(false)
  }),
)
