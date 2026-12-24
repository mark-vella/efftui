// at: ./bad.ts
// expect: effectrc/repeated-switches x2
const icon = kind === "info" ? "i" : kind === "warn" ? "!" : "x"
const color = kind === "info" ? "blue" : kind === "warn" ? "yellow" : "red"

// at: ./good.ts
// accept: effectrc/repeated-switches
import * as Match from "effect/Match"

const meta = Match.value(kind).pipe(
  Match.when("info", () => ({ icon: "i", color: "blue" })),
  Match.when("warn", () => ({ icon: "!", color: "yellow" })),
  Match.orElse(() => ({ icon: "x", color: "red" })),
)
