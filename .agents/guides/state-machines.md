# Keep the rules in one pure function

Read this when something moves through phases (an order, a seat, a job), or when code reads state, waits, and then writes.

## Principle

Put every rule about "what may happen next" in one pure function: `decide(state, command)`. It returns the next state, or nothing when the command is refused. It does no I/O, reads no clock and holds no state.

Three callers then share it, and none of them repeats a rule:

- the **server** reads the state, calls `decide`, and commits the result in one step
- the **test** feeds it thousands of command sequences
- the **TLA model** calls it from every order of overlapping steps

Make waiting a phase of its own. "We asked the bank and have no answer yet" is a state, so other commands can see it.

## Harm

A buyer holds a seat and pays. While the bank answers, the hold expires and someone else takes the seat. The server wakes up and writes "sold" from what it read before the wait. Two people paid for one seat. Each line of that code looks right, and a test that sends one request at a time passes.

## Example

```ts packages/seats/src/Seat.ts
import * as Data from "effect/Data"
import * as Option from "effect/Option"

interface Buyer {
  readonly by: string
}

/** Phases of one seat. `Paying` means the bank has not answered, so the hold cannot expire. */
export type SeatState = Data.TaggedEnum<{ Free: object; Held: Buyer; Paying: Buyer; Sold: Buyer }>

export const SeatState = Data.taggedEnum<SeatState>()

/** Everything that can happen to a seat. */
export type SeatCommand = Data.TaggedEnum<{
  Hold: Buyer
  Expire: object
  StartPayment: Buyer
  AcceptPayment: Buyer
  RefusePayment: Buyer
}>

export const SeatCommand = Data.taggedEnum<SeatCommand>()

const isHeld = SeatState.$is("Held")

const isPaying = SeatState.$is("Paying")

/** Returns the next state, or `None` when the seat refuses the command. */
export const decide =
  (command: SeatCommand) =>
  (state: SeatState): Option.Option<SeatState> => {
    const moveWhen = (allowed: boolean, next: SeatState) => (allowed ? Option.some(next) : Option.none())

    return SeatCommand.$match(command, {
      Hold: (hold) => moveWhen(SeatState.$is("Free")(state), SeatState.Held({ by: hold.by })),
      Expire: () => moveWhen(isHeld(state), SeatState.Free()),
      StartPayment: (start) => moveWhen(isHeld(state) && state.by === start.by, SeatState.Paying({ by: start.by })),
      AcceptPayment: (accept) => moveWhen(isPaying(state) && state.by === accept.by, SeatState.Sold({ by: accept.by })),
      RefusePayment: (refuse) => moveWhen(isPaying(state) && state.by === refuse.by, SeatState.Free()),
    })
  }
```

The server commits with `Ref.modify`, so nothing runs between the read and the write. It never writes from a value it read before the wait. After the bank answers, it sends a new command, and `decide` looks at the state as it is then.

```ts packages/seats/src/Seats.ts
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"

import { decide, SeatCommand, SeatState } from "./Seat.ts"

/** The bank said no. The buyer can use another card. */
export class PaymentRefused extends Schema.TaggedError<PaymentRefused, { readonly brand: unique symbol }>()(
  "PaymentRefused",
  { by: Schema.String },
) {}

/** The seat is not held by this buyer. The buyer can pick another seat. */
export class SeatNotHeld extends Schema.TaggedError<SeatNotHeld, { readonly brand: unique symbol }>()("SeatNotHeld", {
  by: Schema.String,
}) {}

export interface IBank {
  readonly pay: (by: string) => Effect.Effect<void, PaymentRefused>
}

/** Takes money from a buyer. */
export class Bank extends Context.Service<Bank, IBank>()("@acme/seats/Seats/Bank") {}

export interface ISeats {
  readonly hold: (by: string) => Effect.Effect<void, SeatNotHeld>
  readonly expireHold: Effect.Effect<void>
  readonly buy: (by: string) => Effect.Effect<void, PaymentRefused | SeatNotHeld>
}

/** Sells one seat to at most one buyer. */
export class Seats extends Context.Service<Seats, ISeats>()("@acme/seats/Seats") {}

export const makeSeats = Effect.gen(function* () {
  const bank = yield* Bank
  const seat = yield* Ref.make<SeatState>(SeatState.Free())

  const send = (command: SeatCommand) =>
    Ref.modify(seat, (current) =>
      Function.pipe(
        current,
        decide(command),
        Option.match({
          onNone: () => [false, current] as const,
          onSome: (next) => [true, next] as const,
        }),
      ),
    )

  const sendOrFail = (by: string, command: SeatCommand) =>
    send(command).pipe(
      Effect.filterOrFail(
        (accepted) => accepted,
        () => SeatNotHeld.make({ by }),
      ),
      Effect.asVoid,
    )

  const hold = Effect.fn("Seats.hold")((by: string) => sendOrFail(by, SeatCommand.Hold({ by })))

  const buy = Effect.fn("Seats.buy")(function* (by: string) {
    yield* sendOrFail(by, SeatCommand.StartPayment({ by }))

    yield* bank
      .pay(by)
      .pipe(
        Effect.onExit((exit) =>
          send(Exit.isSuccess(exit) ? SeatCommand.AcceptPayment({ by }) : SeatCommand.RefusePayment({ by })),
        ),
      )
  })

  return Seats.of({ hold, expireHold: Effect.asVoid(send(SeatCommand.Expire())), buy })
})

/** Layer that keeps the seat in memory. */
export const seatsLayer = Layer.effect(Seats, makeSeats)
```

The property test tries thousands of sequences. It draws from a fixed list of commands, because random names would almost never hold and buy the same seat.

```ts packages/seats/test/Seat.test.ts
import * as Arbitrary from "effect/Arbitrary"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { assert, it } from "@effect/vitest"

import { decide, SeatCommand, SeatState } from "../src/Seat.ts"

const commands = ["ana", "ben"].flatMap((by) => [
  SeatCommand.Hold({ by }),
  SeatCommand.StartPayment({ by }),
  SeatCommand.AcceptPayment({ by }),
  SeatCommand.RefusePayment({ by }),
  SeatCommand.Expire(),
])

const command = Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 }))).pipe(
  Arbitrary.map((index) => commands[index] ?? SeatCommand.Expire()),
)

const history = Arbitrary.array(command, { minLength: 20, maxLength: 40 })

it.prop(
  "only the buyer who is paying can end up with the seat",
  [history],
  ([sent]) => {
    let state: SeatState = SeatState.Free()

    for (const next of sent) {
      const before: SeatState = state

      state = Function.pipe(
        before,
        decide(next),
        Option.getOrElse(() => before),
      )

      if (SeatState.$is("Sold")(before)) {
        assert.deepStrictEqual(state, before)
      } else if (SeatState.$is("Sold")(state)) {
        assert.deepStrictEqual(before, SeatState.Paying({ by: state.by }))
      }
    }
  },
  { arbitrary: { runs: 1000 } },
)
```

The model below calls the same `decide`. It splits the server's work at the wait: `startPayment` asks the bank, and `bankAccepts` or `bankRefuses` arrives later. The checker tries every order.

```ts packages/seats/seat.tla.ts
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import { decide, SeatCommand, SeatState } from "./src/Seat.ts"

type Buyer = "ana" | "ben"

let seat: SeatState = SeatState.Free()
let asking = { ana: false, ben: false }
let paid = { ana: false, ben: false }

const send = (command: SeatCommand): boolean => {
  const next = Function.pipe(seat, decide(command))

  seat = Option.getOrElse(next, () => seat)

  return Option.isSome(next)
}

export const hold = (by: Buyer): void => {
  send(SeatCommand.Hold({ by }))
}

export const expire = (): void => {
  send(SeatCommand.Expire())
}

export const startPayment = (by: Buyer): void => {
  if (send(SeatCommand.StartPayment({ by }))) {
    asking = { ...asking, [by]: true }
  }
}

export const bankAccepts = (by: Buyer): void => {
  if (!asking[by]) {
    return
  }

  asking = { ...asking, [by]: false }
  paid = { ...paid, [by]: true }
  send(SeatCommand.AcceptPayment({ by }))
}

export const bankRefuses = (by: Buyer): void => {
  if (!asking[by]) {
    return
  }

  asking = { ...asking, [by]: false }
  send(SeatCommand.RefusePayment({ by }))
}

export const onlyOneBuyerPays = (): boolean => !(paid.ana && paid.ben)

export const whoeverPaidHasTheSeat = (): boolean =>
  (!paid.ana && !paid.ben) || (SeatState.$is("Sold")(seat) && paid[seat.by === "ana" ? "ana" : "ben"])
```

Run it with `pnpm exec tla packages/seats/seat.tla.ts -noTE`. To see what it is for, replace the check in `startPayment` with `if (SeatState.$is("Held")(seat) && seat.by === by)`, so the seat never enters `Paying`, and let `bankAccepts` write `Sold` directly. That is the usual server code: read, wait, write. The checker exits 12 and prints the harm above, step by step: Ana holds, Ana asks the bank, the hold expires, Ben holds, Ben asks the bank, both pay.

## What enforces it

- **Typecheck.** `SeatCommand.$match` stops compiling when a command has no rule.
- **Property test**, inside the test run: it finds a wrong rule in `decide`.
- **`pnpm verify`** runs the model: it finds a wrong order of steps around `decide`. `check` does not run it.
- **Trait** `recheck-state-after-waiting`, for hosts that write from a value read before a wait.

Keep both the test and the model. A test of `decide` alone cannot see the race, because the race is in the host.

## Falls short

- The model is not the server. Nobody checks that `startPayment` in the model splits where `buy` really waits. Read the two side by side when `buy` changes.
- `Ref` protects one process. With a database, commit with a conditional write: `UPDATE … WHERE phase = 'Held' AND by = ?`, then check that one row changed.
- A crash while `Paying` leaves the seat stuck. Real code needs one more command that asks the bank what happened.
- Use `Data.TaggedEnum` in the machine, not `Schema`. A model that imports `effect/Schema` took 30 seconds and then failed (exit 75). With `Data` it takes about one second. Decode stored state with a Schema at the edge.
- Short histories miss bugs. With `minLength: 1`, a planted bug took about 700 runs to find. With `minLength: 20`, it took 2 to 28. The price is a longer counterexample: skip the commands that change nothing.

## Cut it when

No step waits between a read and a write, and the thing has two phases or fewer. A boolean and one conditional write are enough. Drop only the model when a single process handles every command one at a time.
