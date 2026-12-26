// at: ./bad.test.ts
// expect: effectrc/require-effect-test-assertion x3
import * as Effect from "effect/Effect"

import { it, layer } from "@effect/vitest"

import { LedgerLayer, closeLedger } from "./ledger.ts"

it.effect("closes the ledger", () => closeLedger)

it.live("closes the ledger on the real clock", () => closeLedger)

layer(LedgerLayer)("ledger", (test) => {
  test.effect("closes", () =>
    Effect.gen(function* () {
      yield* closeLedger
    }),
  )
})

// at: ./good.test.ts
// accept: effectrc/require-effect-test-assertion
import * as Effect from "effect/Effect"

import { assert, expect, it, layer } from "@effect/vitest"
import { deepStrictEqual, strictEqual } from "@effect/vitest/utils"

import { LedgerLayer, closeLedger } from "./ledger.ts"

it.effect("closes the ledger", () =>
  Effect.gen(function* () {
    const ledger = yield* closeLedger

    assert.strictEqual(ledger.status, "closed")
  }),
)

it.live("closes the ledger on the real clock", () =>
  Effect.map(closeLedger, (ledger) => {
    expect(ledger.status).toBe("closed")
  }),
)

layer(LedgerLayer)("ledger", (test) => {
  test.effect("closes", () =>
    Effect.gen(function* () {
      const ledger = yield* closeLedger

      strictEqual(ledger.status, "closed")
      deepStrictEqual(ledger.entries, [])
    }),
  )
})
