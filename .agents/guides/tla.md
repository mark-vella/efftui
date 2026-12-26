# Model-check overlapping steps with TLA-ts

Read this before you write or change a `*.tla.ts` file, or when a retry, a timeout or a second caller can arrive between two steps.

## Principle

A model is a small TypeScript file beside the code. Top-level `let` variables are the state. Each exported function that changes them is one step that nothing can interrupt. Each exported function that returns a boolean is a rule that must always hold. The checker tries every order of the steps.

Read `https://www.tla-ts.com/llms.txt` and the pages it links before you write one. Do not guess its rules or JSDoc tags from memory.

## Harm

Tests run one order of events. The bug is in another order, and it shows up in production once a week. A model can also give false comfort: one that skips an action, or cannot run, looks like a pass if you only read the last line.

## Example

[state-machines.md](state-machines.md) has a full model that calls the same rules as the server.

- Import the pure rules. Write only the waiting in the model: one function up to the wait, another for the answer.
- `tla` skips generator functions, so it never sees inside `Effect.gen`. It runs an `async` function as one step. Never point it at a service module.
- Give parameters small literal types, such as `"ana" | "ben"`. The checker tries every value.

```sh
pnpm exec tla packages/seats/seat.tla.ts -noTE   # one model
pnpm verify                                      # every **/*.tla.ts
```

Always pass `-noTE`, so a failing run leaves no `Program_TTrace_*` files.

| Exit | Meaning | Do |
| --- | --- | --- |
| 0 | No error within the bounds. Look for a line `tla-ts calls no …`: that action was never run, so this is **not** a pass. | Give its parameters a small type |
| 1 | Stopped early: a wrong flag, or a glob that matches no file | Fix the command |
| 10, 14 | An assumption or an `assert` failed | Read the message |
| 11 | Deadlock: no step can run | Read the trace |
| 12 | A rule was broken | Read the trace |
| 13 | A liveness property failed: something that must happen never does | Read the trace |
| 75, 76, 77 | The model could not be evaluated | Simplify what it calls. `effect/Schema` causes 75; use `effect/Data` |
| 150, 151 | The generated spec or config did not parse | Report it upstream |
| 255 | TypeScript that `tla` does not support, or a bad `tsconfig.json` | Read the message |

Only 11, 12, 13 and 14 say something about your design. Report each one with the name of the broken property, the numbered steps and the exit code. Ask before you change application code or weaken a rule.

## What enforces it

`pnpm verify`. It is not part of `check`, and it exits 1 while the project has no model.

## Falls short

- It proves the model, within its bounds. Two buyers do not prove three.
- Nothing links the model's steps to the code's waits. Break the model on purpose once and see it fail.

## Cut it when

The project has no state that two callers can change at once.
