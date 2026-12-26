# Test the rule, not the example you thought of

Read this when you write a test for a rule that says always or never, a fake that keeps state, or a fix for a bug.

## Principle

A test is worth keeping when a realistic mistake turns it red. Pick the shape by what could go wrong:

| What you know | Write | Cost |
| --- | --- | --- |
| One case that must work | An example | Minutes |
| A rule for every input | A **property**: the runner looks for the input that breaks it | Minutes |
| A fake must act like the real service | A **contract**: the same cases run against both | An hour, once per service |
| Calls overlap | See [state-machines.md](state-machines.md) | An hour or more |

Do not assert call order or log text, unless that is the contract. A correct rewrite must keep the test green.

## Harm

- A split of 100 between 4 people passes. A split of 100 between 3 loses a cent, and nobody tried it.
- A fake accepts what the real store refuses. Every test is green, and the first real call fails.
- A test for a bug fix passes on the old code too. The bug comes back unseen.

## Example

**A property.** The rule: the parts always add up to the bill.

```ts packages/stock/src/splitBill.ts
interface Bill {
  readonly cents: number
  readonly people: number
}

/** Splits a bill into parts that differ by at most one cent. */
export const splitBill = ({ cents, people }: Bill): ReadonlyArray<number> => {
  const base = Math.floor(cents / people)
  const rest = cents - base * people

  return Array.from({ length: people }, (_, index) => (index < rest ? base + 1 : base))
}
```

```ts packages/stock/test/splitBill.test.ts
import * as Schema from "effect/Schema"

import { assert, it } from "@effect/vitest"

import { splitBill } from "../src/splitBill.ts"

const Cents = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 }))
const People = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))

it("splits an even bill", () => {
  assert.deepStrictEqual(splitBill({ cents: 100, people: 4 }), [25, 25, 25, 25])
})

it.prop("parts add up to the bill and differ by at most one cent", [Cents, People], ([cents, people]) => {
  const parts = splitBill({ cents, people })
  const total = parts.reduce((sum, part) => sum + part, 0)

  return parts.length === people && total === cents && Math.max(...parts) - Math.min(...parts) <= 1
})
```

Without `rest`, the first test stays green and the property fails.

**A contract.** The domain package owns the service, and the cases that every version of it must pass.

```ts packages/stock/src/Stock.ts
import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

/** Fewer items are left than the buyer asked for. The buyer can ask for less. */
export class OutOfStock extends Schema.TaggedError<OutOfStock, { readonly brand: unique symbol }>()("OutOfStock", {
  left: Schema.Int,
}) {}

export interface IStock {
  readonly add: (item: string, count: number) => Effect.Effect<void>
  /** Takes items and returns how many are left. */
  readonly take: (item: string, count: number) => Effect.Effect<number, OutOfStock>
}

/** Counts the items a shop can still sell. */
export class Stock extends Context.Service<Stock, IStock>()("@acme/stock/Stock") {}
```

```ts packages/stock/test/support/stockContract.ts
import * as Effect from "effect/Effect"
import type * as Layer from "effect/Layer"

import { Stock } from "@acme/stock/Stock"
import { assert, layer } from "@effect/vitest"

/** Runs the cases every `Stock` must pass. Each case uses its own item, because a real store is shared. */
export const stockContract = <E>(options: { readonly name: string; readonly stock: Layer.Layer<Stock, E> }) => {
  layer(options.stock)(`Stock contract: ${options.name}`, (it) => {
    it.effect("takes what is there", () =>
      Effect.gen(function* () {
        const stock = yield* Stock

        yield* stock.add("apple", 3)

        const left = yield* stock.take("apple", 2)

        assert.strictEqual(left, 1)
      }),
    )

    it.effect("refuses to take more, and changes nothing", () =>
      Effect.gen(function* () {
        const stock = yield* Stock

        yield* stock.add("pear", 1)

        const refused = yield* stock.take("pear", 2).pipe(Effect.flip)
        const left = yield* stock.take("pear", 1)

        assert.strictEqual(refused.left, 1)
        assert.strictEqual(left, 0)
      }),
    )
  })
}
```

The adapter's tests live in another package, so `packages/stock/package.json` exports the test support under its own path:

```json packages/stock/package.json
{
  "name": "@acme/stock",
  "private": true,
  "type": "module",
  "exports": {
    "./testing/*": "./test/support/*.ts",
    "./*": "./src/*.ts"
  },
  "dependencies": {
    "effect": "catalog:runtime"
  },
  "devDependencies": {
    "@effect/vitest": "catalog:development"
  }
}
```

The fake is a real implementation in memory. It passes the contract too.

```ts packages/stock/test/support/stockMemory.ts
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"

import { OutOfStock, Stock } from "@acme/stock/Stock"

/** Layer that keeps the counts in memory. */
export const stockMemoryLayer = Layer.effect(
  Stock,
  Effect.gen(function* () {
    const counts = yield* Ref.make<ReadonlyMap<string, number>>(new Map())

    const add = Effect.fn("Stock.add")((item: string, count: number) =>
      Ref.update(counts, (current) => new Map(current).set(item, (current.get(item) ?? 0) + count)),
    )

    const take = Effect.fn("Stock.take")(function* (item: string, count: number) {
      const { enough, left } = yield* Ref.modify(counts, (current) => {
        const before = current.get(item) ?? 0

        return before < count
          ? [{ enough: false, left: before }, current]
          : [{ enough: true, left: before - count }, new Map(current).set(item, before - count)]
      })

      return enough ? left : yield* OutOfStock.make({ left })
    })

    return Stock.of({ add, take })
  }),
)
```

```ts packages/stock/test/stockMemory.test.ts
import { stockContract } from "./support/stockContract.ts"
import { stockMemoryLayer } from "./support/stockMemory.ts"

stockContract({ name: "memory", stock: stockMemoryLayer })
```

The adapter package adds one file with the real layer. The name ends in `.integration.test.ts`, because it touches a disk or a vendor:

```ts unchecked
import { stockContract } from "@acme/stock/testing/stockContract"

import { sqlStockLayer } from "../src/SqlStock.ts"

stockContract({ name: "sql", stock: sqlStockLayer })
```

**A bug fix.** Commit first, then show that the new test fails on the old code:

```sh
git restore --source=<base> -- packages/<name>/src
pnpm exec vitest run packages/<name> --reporter=verbose
git restore packages/<name>/src
```

It must fail on its assertion. A file that cannot load proves nothing.

## What enforces it

- **The fence** proves that a failing test and a broken property turn the gate red.
- **`test/workspace.test.ts`** fails when a test file is in no Vitest project.
- **Lint** refuses tests that assert nothing, compare a constant with itself, or mock a module.
- Nothing checks that a stateful fake has a contract. The trait `fake-effect-boundary-services` asks for one.

## Falls short

- A property can check nothing and still pass: a callback that ignores its input, or an `it.effect.prop` that succeeds with anything but `false`.
- A property can hold on code that does nothing. Pair it with one example.
- A bug that needs one input in a thousand shows up in about one run of 100 inputs in ten. Generate likely collisions, not only more inputs.
- A contract covers the cases you wrote. Run the vendor's side on a schedule, and let missing credentials fail that job.
- Alchemy domains run on their own clock. Test their deadlines with `Story.clock` and `Story.advance`. The in-memory domain ignores `TestClock`, so a deadline never fires and nothing fails.

## Cut it when

The rule is one odd case nobody wrote down, the function only passes a value on, or Effect already ships the memory layer.
