---
name: choose-pipes-by-step-count
subject: TypeScript code that applies two or more Effect-style transformation
  steps to a value.
requirement: When two or more steps transform a value, write one pipe of
  data-last steps starting from the value, such as `pipe(calls,
  Array.map(proposedChangeOf), Array.getSomes)` or `value.pipe(step1, step2)`;
  never nest one step's call inside another's. Bind an intermediate value to a
  name instead only when that name tells the reader something. Give an
  application-owned function used as a pipe step a data-last form with
  `Function.dual`.
applicability: Single-step calls are not restricted by this rule — direct
  data-first calls, `value.pipe(step)` on `Pipeable` values (matching
  `missedPipeableOpportunity`), single-step `pipe(value, fn(args))` when `fn`
  has no data-first overload (such as `Schema.decodeEffect(schema)` or
  `Array.sortBy(order)`), and `schema.pipe(Schema.optional)` for Schema field
  modifiers all stay. A call that builds a value rather than transforming one,
  such as `Effect.gen(...)`, `Option.some(...)`, or a constructor, is not a
  step. `sequence-effects-with-gen` decides when effects that run in order
  become a generator; this rule decides how multi-step transformations are
  written.
purpose: Nested calls read inside out, from the innermost value outward; a pipe
  starts from the value and reads in the order the steps run, keeps each step's
  arguments next to its name, and infers the types a nested call has to
  annotate.
---

```ts
// Two or more steps
// Avoid: read from the inside out
Array.getSomes(Array.map(calls, proposedChangeOf))
Array.map(Array.filter(decks, (deck) => !deck.deleted), toRow)

// Prefer
pipe(calls, Array.map(proposedChangeOf), Array.getSomes)
pipe(decks, Array.filter((deck) => !deck.deleted), Array.map(toRow))

// Also fine, when the intermediate value has a name worth reading
const visible = Array.filter(decks, (deck) => !deck.deleted)
return Array.map(visible, toRow)

// Three or more steps
pipe(rival, Run.advanceTo(tick), Run.turn(steer), Run.score)
```
