// at: ./bad.ts
// expect: effectrc/no-inline-disable x1
// oxlint-disable-next-line no-console
console.log("debug")

// at: ./good.ts
// accept: effectrc/no-inline-disable
import * as Effect from "effect/Effect"

yield * Effect.log("debug")
