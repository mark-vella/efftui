// at: ./text.ts
// expect: typescript/restrict-template-expressions x1, typescript/restrict-plus-operands x1, no-template-curly-in-string x1
export const url = (id: string | undefined) => `/users/${id}`

export const key = (id: string | undefined) => "user:" + id

export const greeting = "Hello ${name}"

// at: ./suppressed.ts
// expect: typescript/ban-ts-comment x1
// @ts-expect-error: known upstream limitation
export const port: number = "one"

// at: ./owner.types.ts
// accept: everything
declare const setPort: (port: number) => void

setPort(1)

// @ts-expect-error: TS2345 a port is a number
setPort("one")

// at: ./cycle/a.ts
// expect: import/no-cycle x1
import { b } from "./b.ts"

export const a = (): number => b()

// at: ./cycle/b.ts
// expect: import/no-cycle x1
import { a } from "./a.ts"

export const b = (): number => a()

// at: ./process.ts
// expect: unicorn/no-process-exit x1, no-unreachable-loop x1, typescript/no-deprecated x1
/** @deprecated Use `stop`. */
const halt = (): void => undefined

export const first = (items: ReadonlyArray<string>) => {
  for (const item of items) {
    return item
  }

  halt()

  return process.exit(1)
}

// at: ./stubs.test.ts
// expect: vitest/no-restricted-vi-methods x3
import { vi } from "vitest"

vi.hoisted(() => 1)
vi.stubEnv("PORT", "1")
vi.stubGlobal("fetch", undefined)

// at: ./spies.test.ts
// accept: vitest/no-restricted-vi-methods
import { vi } from "vitest"

const seen = vi.fn()
