import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

import type { ListMeta } from "./ListMeta.ts"

/** The most encoded JSON bytes a response spends on its lists. */
export const ResponseByteBudget = 256 * 1024

const MaxTextLength = 1024

export type Clipped<A> = {
  readonly value: A
  readonly clipped: number
}

const isHighSurrogate = Number.between({ minimum: 0xd8_00, maximum: 0xdb_ff })

export const clipText = (text: string): Clipped<string> => {
  if (text.length <= MaxTextLength) {
    return { value: text, clipped: 0 }
  }

  const end = isHighSurrogate(text.charCodeAt(MaxTextLength - 1)) ? MaxTextLength - 1 : MaxTextLength

  return { value: `${String.slice(text, 0, end)}…`, clipped: 1 }
}

export const clippedCount = <A>(values: ReadonlyArray<Clipped<A>>) =>
  Function.pipe(
    values,
    Array.map((item) => item.clipped),
    Number.sumAll,
  )

export const encodedSize = <S extends Schema.Top & { readonly EncodingServices: never }>(schema: S) => {
  const encode = Schema.encodeResult(Schema.fromJsonString(Schema.toCodecJson(schema)))

  return (value: S["Type"]) => new TextEncoder().encode(Result.getOrThrow(encode(value))).length
}

type Fitted<A> = {
  readonly items: ReadonlyArray<A>
  readonly meta: ListMeta
  readonly bytes: number
}

/**
 * The leading `items`, at most `limit`, whose encoded sizes add up to no more than `budget` bytes, with the meta that
 * says how the list was cut.
 */
export const fit = <A>(list: {
  readonly items: ReadonlyArray<Clipped<A>>
  readonly limit: number
  readonly budget: number
  readonly size: (item: A) => number
}): Fitted<A> => {
  const { items, limit, budget, size } = list

  const candidates = Array.take(items, limit)

  const totals = Function.pipe(
    candidates,
    Array.scan(0, (total, item) => total + size(item.value)),
    Array.drop(1),
  )

  const fitting = Array.takeWhile(totals, (total) => total <= budget).length
  const kept = Array.take(candidates, fitting)

  return {
    items: Array.map(kept, (item) => item.value),
    meta: {
      limit,
      total: items.length,
      returned: kept.length,
      truncated: kept.length < items.length,
      byteBudgetReached: kept.length < candidates.length,
      clippedValues: clippedCount(kept),
    },
    bytes: Array.get(totals, fitting - 1).pipe(Option.getOrElse(() => 0)),
  }
}
