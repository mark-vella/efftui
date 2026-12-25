import * as Array from "effect/Array"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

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

  return { value: `${text.slice(0, end)}…`, clipped: 1 }
}

export const clippedCount = <A>(values: ReadonlyArray<Clipped<A>>) =>
  Number.sumAll(Array.map(values, ({ clipped }) => clipped))

const utf8 = new TextEncoder()

export const encodedSize = <S extends Schema.Top & { readonly EncodingServices: never }>(schema: S) => {
  const encode = Schema.encodeResult(Schema.fromJsonString(Schema.toCodecJson(schema)))

  return (value: S["Type"]) => utf8.encode(Result.getOrThrow(encode(value))).length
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
export const fit = <A>({
  items,
  limit,
  budget,
  size,
}: {
  readonly items: ReadonlyArray<Clipped<A>>
  readonly limit: number
  readonly budget: number
  readonly size: (item: A) => number
}): Fitted<A> => {
  const candidates = Array.take(items, limit)

  const totals = Array.drop(
    Array.scan(candidates, 0, (total, item) => total + size(item.value)),
    1,
  )

  const fitting = Array.takeWhile(totals, (total) => total <= budget).length
  const kept = Array.take(candidates, fitting)

  return {
    items: Array.map(kept, ({ value }) => value),
    meta: {
      limit,
      total: items.length,
      returned: kept.length,
      truncated: kept.length < items.length,
      byteBudgetReached: kept.length < candidates.length,
      clippedValues: clippedCount(kept),
    },
    bytes: Option.getOrElse(Array.get(totals, fitting - 1), () => 0),
  }
}
