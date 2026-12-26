// at: ./bad.ts
// expect: effectrc/no-manual-tag-comparison x1
switch (event._tag) {
  case "Created":
    return event.id
  case "Deleted":
    return event.id
}

// at: ./good.ts
// accept: effectrc/no-manual-tag-comparison
import * as Match from "effect/Match"

Match.value(event).pipe(
  Match.tagsExhaustive({
    Created: (e) => e.id,
    Deleted: (e) => e.id,
  }),
)
