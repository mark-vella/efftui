// at: ./bad.ts
// expect: effectrc/no-raw-runtime-input x5
import { performance as clock } from "node:perf_hooks"

export const started = performance.now()

export const again = globalThis.performance.now() + clock.now()

export const precise = process.hrtime.bigint()

export const bytes = crypto.getRandomValues(new Uint8Array(16))

// at: ./good.ts
// accept: effectrc/no-raw-runtime-input
import * as Clock from "effect/Clock"

const performance = { now: () => 1 }

export const shadowed = performance.now()

export const started = Clock.monotonicTimeNanos
