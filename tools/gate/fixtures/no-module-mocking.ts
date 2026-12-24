// at: ./bad.test.ts
// expect: effectrc/no-module-mocking x1
import { vi } from "vitest"

vi.mock("./Mailer.ts")

// at: ./bad-effect.test.ts
// expect: effectrc/no-module-mocking x1
import { vi } from "@effect/vitest"

vi.doMock("./Mailer.ts")

// at: ./good.test.ts
// accept: effectrc/no-module-mocking
import { vi } from "@effect/vitest"

export const send = vi.fn()
