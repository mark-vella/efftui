// at: ./bad.test.ts
// expect: effectrc/no-source-text-assertions x3
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"

import { readFileSync } from "node:fs"

import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, expect, it } from "@effect/vitest"

const source = readFileSync(new URL("../src/invoice.ts", import.meta.url), "utf8")

it("exports the invoice", () => {
  expect(source).toContain("export const invoice")
  expect(/export const total/u.test(source)).toBe(true)
})

it.effect("exports the ledger", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString("src/ledger.ts")

    assert.include(text, "export const ledger")
  }).pipe(Effect.provide(NodeServices.layer)),
)

// at: ./good.test.ts
// accept: effectrc/no-source-text-assertions
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Path from "effect/Path"

import { readFileSync } from "node:fs"

import * as NodeServices from "@effect/platform-node/NodeServices"
import { assert, expect, it } from "@effect/vitest"

import { generateClient } from "./generate.ts"

const fixture = readFileSync(new URL("fixtures/invoice.json", import.meta.url), "utf8")

it("keeps the invoice id", () => {
  expect(fixture).toContain("invoice-1")
})

it.effect("writes the client", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped()

    yield* generateClient(directory)

    const text = yield* fs.readFileString(path.join(directory, "client.ts"))

    assert.include(text, "export const client")
  }).pipe(Effect.provide(NodeServices.layer)),
)
