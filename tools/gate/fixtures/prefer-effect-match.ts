// at: ./bad.ts
// expect: effectrc/prefer-effect-match x1
const label = status === "open" ? "Open" : status === "closed" ? "Closed" : "Draft"

// at: ./good.ts
// accept: effectrc/prefer-effect-match
import * as Match from "effect/Match"

const label = Match.value(status).pipe(
  Match.when("open", () => "Open"),
  Match.when("closed", () => "Closed"),
  Match.orElse(() => "Draft"),
)
