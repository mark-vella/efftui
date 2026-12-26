// at: ./clean.ts
// accept: everything
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

export class ProbeLedgerError extends Schema.TaggedError<ProbeLedgerError, { readonly brand: unique symbol }>()(
  "ProbeLedgerError",
  {
    accountId: Schema.String,
    reason: Schema.String,
  },
) {}

const ProbeEntrySchema = Schema.Struct({
  accountId: Schema.String,
  amount: Schema.Int,
})

const decodeProbeEntry = Schema.decodeUnknownEffect(Schema.fromJsonString(ProbeEntrySchema))

export class ProbeLedger extends Context.Service<
  ProbeLedger,
  {
    readonly total: (accountId: string) => Effect.Effect<number, ProbeLedgerError>
  }
>()("{package}/{probe}/control/clean/ProbeLedger") {}

export const ProbeLedgerLayer = Layer.effect(
  ProbeLedger,
  Effect.gen(function* () {
    const total = Effect.fn("ProbeLedger.total")(function* (accountId: string) {
      if (accountId.length === 0) {
        return yield* ProbeLedgerError.make({ accountId, reason: "empty accountId" })
      }

      const entry = yield* decodeProbeEntry(`{"accountId":"${accountId}","amount":42}`).pipe(
        Effect.tapError((cause) => Effect.logError("decode failed", cause)),
        Effect.mapError(() => ProbeLedgerError.make({ accountId, reason: "invalid entry" })),
      )

      return entry.amount
    })

    return ProbeLedger.of({ total })
  }),
)

// at: ./unformatted.ts
// expect: oxfmt
export const   unformatted  =  (  x:number  )=>{return x+1;};
