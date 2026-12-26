// at: ./bad.test.ts
// expect: effectrc/no-existence-only-tests x3
import { assert, expect, it } from "@effect/vitest"

import { createInvoice } from "./invoice.ts"

it("creates an invoice", () => {
  expect(createInvoice()).toBeDefined()
})

it("creates a truthy invoice", () => {
  const invoice = createInvoice()

  expect(invoice).toBeTruthy()
  expect(invoice).not.toBeNull()
  expect(invoice).not.toBeUndefined()
})

it("creates an invoice for assert", () => {
  const invoice = createInvoice()

  assert.isDefined(invoice)
  assert.isNotNull(invoice)
})

// at: ./good.test.ts
// accept: effectrc/no-existence-only-tests
import { assert, expect, it } from "@effect/vitest"

import { createInvoice } from "./invoice.ts"

it("creates an open invoice", () => {
  const invoice = createInvoice()

  expect(invoice).toBeDefined()
  expect(invoice.status).toBe("open")
})

it("creates an invoice in euro", () => {
  const invoice = createInvoice()

  assert.isDefined(invoice)
  assert.strictEqual(invoice.currency, "EUR")
})
